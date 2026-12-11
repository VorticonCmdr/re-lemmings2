// Export a program's reverse-engineering annotations (functions, labels, comments,
// defined data) to a per-module JSON file, with every address converted to a
// MODULE-RELATIVE byte offset (offset into the RKO code blob / shared chunk, or
// into L2.EXE's MZ load image).
//
// Read-only: the script never modifies the program, so it is safe to run with
// analyzeHeadless -readOnly -noanalysis.
//
// Script arguments (positional):
//   1. outFile    JSON file to write. If it already exists, only the given section
//                 is replaced and other sections are kept, so a module's code blob
//                 and shared chunk (two Ghidra programs) can share one file.
//   2. section    Section key, e.g. "code", "shared" or "image".
//   3. fileBase   (optional, default 0) File offset, within the file the program was
//                 imported from, that corresponds to module offset 0. 0 for the raw
//                 *_RKO_code.bin / *_RKO_shared.bin blobs; 0x200 for L2.EXE (the MZ
//                 header is 0x200 bytes, the load image follows it).
//   4. module     (optional) Module name stored at the top level, e.g. "L2".
//   5. file       (optional) Game file name stored at the top level, e.g. "L2.RKO".
//
// Offset formula: Ghidra records, for every initialized memory block, which byte of
// the imported file backs it (MemoryBlockSourceInfo / FileBytes). The script finds
// the linear address that corresponds to module offset 0 (baseLinear) from the
// first file-backed block, then uses   offset = linear(addr) - baseLinear   for
// every address. It checks that formula against the file-bytes mapping for every
// exported address that is file-backed and reports the mismatch count in
// source.offsetCheck (it must be 0). For segmented (x86 real-mode) addresses
// linear = segment*16 + offset, which is what Address.getOffset() returns.
//
// For every function entry and defined data item, the first (up to) 16 bytes in
// program memory are recorded as hex ("bytes"), so a test can compare them with
// the real file at the exported offset. Note: for an MZ program Ghidra applies
// segment relocations to memory, so relocated words differ from the file.
//
// Example:
//   analyzeHeadless /path/to/proj Pushover -process L2_RKO_code.bin -readOnly \
//     -noanalysis -scriptPath tools/ghidra -postScript ExportAnnotations.java \
//     docs/asm/L2.annotations.json code 0 L2 L2.RKO
//
//@category Export

import java.io.File;
import java.io.FileReader;
import java.io.FileWriter;
import java.io.Reader;
import java.io.Writer;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressIterator;
import ghidra.program.model.address.AddressRange;
import ghidra.program.model.address.AddressSetView;
import ghidra.program.model.listing.CommentType;
import ghidra.program.model.listing.Data;
import ghidra.program.model.listing.DataIterator;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.FunctionIterator;
import ghidra.program.model.listing.Listing;
import ghidra.program.model.mem.Memory;
import ghidra.program.model.mem.MemoryBlock;
import ghidra.program.model.mem.MemoryBlockSourceInfo;
import ghidra.program.model.symbol.SourceType;
import ghidra.program.model.symbol.Symbol;
import ghidra.program.model.symbol.SymbolIterator;
import ghidra.program.model.symbol.SymbolTable;
import ghidra.program.model.symbol.SymbolType;

public class ExportAnnotations extends GhidraScript {

	/** A function whose body is larger than this many bytes is flagged as suspicious. */
	private static final long LARGE_BODY = 0x1000;
	/** A function body made of more disjoint ranges than this is flagged as suspicious. */
	private static final int MANY_RANGES = 8;

	private Memory mem;
	private long baseLinear;
	private long fileBase;
	private int offsetChecked = 0;
	private int offsetMismatches = 0;

	@Override
	public void run() throws Exception {
		String[] args = getScriptArgs();
		if (args.length < 2) {
			throw new IllegalArgumentException(
				"usage: ExportAnnotations <outFile> <section> [fileBase] [module] [file]");
		}
		File outFile = new File(args[0]);
		String section = args[1];
		fileBase = args.length > 2 ? Long.decode(args[2]) : 0;
		String module = args.length > 3 ? args[3] : null;
		String gameFile = args.length > 4 ? args[4] : null;

		mem = currentProgram.getMemory();
		baseLinear = findBaseLinear();

		JsonObject sec = new JsonObject();
		JsonArray functions = exportFunctions();
		JsonArray labels = exportLabels();
		JsonArray comments = exportComments();
		JsonArray data = exportData();
		sec.add("source", exportSource()); // after the others: includes offsetCheck totals
		sec.add("functions", functions);
		sec.add("labels", labels);
		sec.add("comments", comments);
		sec.add("data", data);
		sec.add("outsideBlocks", outside);

		JsonObject root = new JsonObject();
		if (outFile.exists()) {
			try (Reader r = new FileReader(outFile)) {
				root = JsonParser.parseReader(r).getAsJsonObject();
			}
		}
		if (module != null) root.addProperty("module", module);
		if (gameFile != null) root.addProperty("file", gameFile);
		JsonObject sections = root.has("sections") ? root.getAsJsonObject("sections") : new JsonObject();
		sections.add(section, sec);
		// keep sections in a stable key order
		JsonObject sorted = new JsonObject();
		sections.keySet().stream().sorted().forEach(k -> sorted.add(k, sections.get(k)));
		root.add("sections", sorted);

		if (outFile.getParentFile() != null) outFile.getParentFile().mkdirs();
		try (Writer w = new FileWriter(outFile)) {
			writeJson(w, root, 0);
			w.write("\n");
		}
		println(String.format("%s [%s]: %d functions, %d labels, %d comments, %d data; offset check %d/%d mismatches -> %s",
			currentProgram.getName(), section, functions.size(), labels.size(), comments.size(), data.size(),
			offsetMismatches, offsetChecked, outFile));
		if (offsetMismatches > 0) {
			printerr("OFFSET FORMULA MISMATCHES: " + offsetMismatches);
		}
	}

	// ---- JSON output --------------------------------------------------------

	private static final Gson COMPACT = new GsonBuilder().disableHtmlEscaping().create();

	/**
	 * Pretty-print the outer levels (root, sections, section, record arrays) and
	 * write everything from depth 4 down (one function/label/comment/data record,
	 * one memory block) compactly on a single line, so the files stay readable and
	 * diff well.
	 */
	private static void writeJson(Writer w, JsonElement e, int depth) throws java.io.IOException {
		String ind = "  ".repeat(depth + 1);
		if (depth >= 4 || e.isJsonPrimitive() || e.isJsonNull()) {
			w.write(COMPACT.toJson(e));
		}
		else if (e.isJsonObject()) {
			JsonObject o = e.getAsJsonObject();
			if (o.size() == 0) { w.write("{}"); return; }
			w.write("{\n");
			int i = 0;
			for (String k : o.keySet()) {
				w.write(ind + COMPACT.toJson(k) + ": ");
				writeJson(w, o.get(k), depth + 1);
				w.write(++i < o.size() ? ",\n" : "\n");
			}
			w.write("  ".repeat(depth) + "}");
		}
		else {
			JsonArray a = e.getAsJsonArray();
			if (a.size() == 0) { w.write("[]"); return; }
			w.write("[\n");
			for (int i = 0; i < a.size(); i++) {
				w.write(ind);
				writeJson(w, a.get(i), depth + 1);
				w.write(i + 1 < a.size() ? ",\n" : "\n");
			}
			w.write("  ".repeat(depth) + "]");
		}
	}

	// ---- address mapping ----------------------------------------------------

	/** File offset backing addr, or -1 if not file-backed. */
	private long fileOffsetOf(Address addr) {
		MemoryBlock b = mem.getBlock(addr);
		if (b == null || !b.isInitialized()) return -1;
		for (MemoryBlockSourceInfo si : b.getSourceInfos()) {
			if (si.contains(addr) && si.getFileBytes().isPresent()) {
				return si.getFileBytesOffset(addr);
			}
		}
		return -1;
	}

	private long findBaseLinear() {
		for (MemoryBlock b : mem.getBlocks()) {
			if (!b.isInitialized() || !b.getStart().isLoadedMemoryAddress()) continue;
			long fo = fileOffsetOf(b.getStart());
			if (fo >= 0) return b.getStart().getOffset() - (fo - fileBase);
		}
		throw new IllegalStateException("no file-backed memory block; cannot derive base address");
	}

	/**
	 * Addresses outside the loaded image (e.g. the MZ loader's HEADER block, which
	 * Ghidra puts in a separate non-loaded address space) have no module offset and
	 * are skipped; the count is reported in source.skippedNonLoaded.
	 */
	private int skipped = 0;

	private boolean skip(Address a) {
		if (a.isLoadedMemoryAddress()) return false;
		skipped++;
		return true;
	}

	/**
	 * Records at a loaded address that no memory block covers (seen for switch-case
	 * labels Ghidra's analysis derived from misread jump tables, pointing past the
	 * end of the blob) go to a separate "outsideBlocks" array instead of the main
	 * arrays, so every offset in the main arrays is guaranteed to lie in the blob.
	 */
	private final JsonArray outside = new JsonArray();

	private JsonArray dest(Address a, JsonArray main, String kind, JsonObject rec) {
		if (mem.getBlock(a) != null) return main;
		rec.addProperty("kind", kind);
		return outside;
	}

	private long off(Address addr) {
		long o = addr.getOffset() - baseLinear;
		long fo = fileOffsetOf(addr);
		if (fo >= 0) {
			offsetChecked++;
			if (fo - fileBase != o) offsetMismatches++;
		}
		return o;
	}

	private String bytesAt(Address addr, int max) {
		MemoryBlock b = mem.getBlock(addr);
		if (b == null || !b.isInitialized()) return null;
		long avail = b.getEnd().subtract(addr) + 1;
		int n = (int) Math.min(max, avail);
		byte[] buf = new byte[n];
		try {
			mem.getBytes(addr, buf);
		}
		catch (Exception e) {
			return null;
		}
		StringBuilder sb = new StringBuilder();
		for (byte x : buf) sb.append(String.format("%02x", x & 0xff));
		return sb.toString();
	}

	// ---- sections -----------------------------------------------------------

	private JsonObject exportSource() {
		JsonObject s = new JsonObject();
		s.addProperty("program", currentProgram.getName());
		s.addProperty("projectPath", currentProgram.getDomainFile().getPathname());
		s.addProperty("language", currentProgram.getLanguageID().getIdAsString());
		s.addProperty("imageBase", currentProgram.getImageBase().toString());
		s.addProperty("baseLinear", baseLinear);
		s.addProperty("fileBase", fileBase);
		s.addProperty("offsetFormula",
			"offset = linear(address) - baseLinear, linear = segment*16 + offset; " +
				"baseLinear chosen so that offset = (file offset backing the address) - fileBase");
		JsonObject check = new JsonObject();
		check.addProperty("fileBackedAddressesChecked", offsetChecked);
		check.addProperty("mismatches", offsetMismatches);
		s.add("offsetCheck", check);
		s.addProperty("skippedNonLoaded", skipped);
		JsonArray blocks = new JsonArray();
		for (MemoryBlock b : mem.getBlocks()) {
			JsonObject o = new JsonObject();
			o.addProperty("name", b.getName());
			o.addProperty("start", b.getStart().toString());
			o.addProperty("loaded", b.getStart().isLoadedMemoryAddress());
			if (b.getStart().isLoadedMemoryAddress()) {
				o.addProperty("startOffset", b.getStart().getOffset() - baseLinear);
			}
			o.addProperty("size", b.getSize());
			o.addProperty("initialized", b.isInitialized());
			long fo = fileOffsetOf(b.getStart());
			if (fo >= 0) o.addProperty("fileOffset", fo);
			blocks.add(o);
		}
		s.add("memoryBlocks", blocks);
		s.addProperty("exportDate", Instant.now().toString());
		s.addProperty("exportedBy", "tools/ghidra/ExportAnnotations.java");
		return s;
	}

	private JsonArray exportFunctions() {
		List<Function> fns = new ArrayList<>();
		FunctionIterator it = currentProgram.getFunctionManager().getFunctions(true);
		while (it.hasNext()) fns.add(it.next());
		fns.sort(Comparator.comparing(Function::getEntryPoint));
		JsonArray arr = new JsonArray();
		for (Function f : fns) {
			if (f.isExternal() || skip(f.getEntryPoint())) continue;
			JsonObject o = new JsonObject();
			o.addProperty("offset", off(f.getEntryPoint()));
			o.addProperty("name", f.getName());
			Symbol sym = f.getSymbol();
			o.addProperty("isDefaultName", sym.getSource() == SourceType.DEFAULT);
			o.addProperty("nameSource", sym.getSource().toString());
			JsonArray body = new JsonArray();
			AddressSetView bv = f.getBody();
			long bodySize = 0;
			for (AddressRange r : bv) {
				JsonArray pr = new JsonArray();
				pr.add(off(r.getMinAddress()));
				pr.add(r.getLength());
				body.add(pr);
				bodySize += r.getLength();
			}
			o.add("body", body); // [startOffset, length] pairs
			o.addProperty("bodySize", bodySize);
			if (f.getSignatureSource() != SourceType.DEFAULT) {
				o.addProperty("signature", f.getPrototypeString(false, false));
				o.addProperty("signatureSource", f.getSignatureSource().toString());
			}
			if (f.isThunk()) o.addProperty("thunk", true);
			// suspicious body: very large, widely scattered, has code before its entry, or
			// swallows other functions' entry points. Hand-written asm shares tails between
			// routines, so a flag means "check by hand", not "wrong".
			JsonArray reasons = new JsonArray();
			if (bodySize > LARGE_BODY) reasons.add("bodySize>" + LARGE_BODY);
			if (bv.getNumAddressRanges() > MANY_RANGES) {
				reasons.add(bv.getNumAddressRanges() + "DisjointRanges");
			}
			if (bv.getMinAddress() != null && bv.getMinAddress().compareTo(f.getEntryPoint()) < 0) {
				reasons.add("rangesBeforeEntry");
			}
			if (bv.getMinAddress() != null &&
				bv.getMaxAddress().subtract(bv.getMinAddress()) > LARGE_BODY) {
				reasons.add("bodySpan>" + LARGE_BODY);
			}
			int swallowed = 0;
			for (Function g : fns) {
				if (g != f && bv.contains(g.getEntryPoint())) swallowed++;
			}
			if (swallowed > 0) reasons.add("bodyContains" + swallowed + "OtherFunctionEntries");
			if (reasons.size() > 0) o.add("suspiciousBody", reasons);
			String b = bytesAt(f.getEntryPoint(), 16);
			if (b != null) o.addProperty("bytes", b);
			dest(f.getEntryPoint(), arr, "function", o).add(o);
		}
		return arr;
	}

	private JsonArray exportLabels() {
		SymbolTable st = currentProgram.getSymbolTable();
		List<Symbol> syms = new ArrayList<>();
		SymbolIterator it = st.getAllSymbols(true);
		while (it.hasNext()) {
			Symbol s = it.next();
			if (s.isExternal() || skip(s.getAddress())) continue;
			if (s.getSource() == SourceType.DEFAULT) continue;
			if (s.getSymbolType() == SymbolType.FUNCTION) continue;
			if (s.getSymbolType() != SymbolType.LABEL) continue;
			syms.add(s);
		}
		syms.sort(Comparator.comparing(Symbol::getAddress).thenComparing(s -> s.getName()));
		JsonArray arr = new JsonArray();
		for (Symbol s : syms) {
			JsonObject o = new JsonObject();
			o.addProperty("offset", off(s.getAddress()));
			o.addProperty("name", s.getName());
			o.addProperty("source", s.getSource().toString());
			if (!s.isPrimary()) o.addProperty("primary", false);
			if (!s.getParentNamespace().isGlobal()) {
				o.addProperty("namespace", s.getParentNamespace().getName(true));
			}
			dest(s.getAddress(), arr, "label", o).add(o);
		}
		return arr;
	}

	private static final CommentType[] TYPES = {
		CommentType.PLATE, CommentType.PRE, CommentType.POST, CommentType.EOL, CommentType.REPEATABLE };

	private JsonArray exportComments() {
		Listing listing = currentProgram.getListing();
		JsonArray arr = new JsonArray();
		AddressIterator it = listing.getCommentAddressIterator(mem, true);
		while (it.hasNext()) {
			Address a = it.next();
			if (skip(a)) continue;
			for (CommentType t : TYPES) {
				String c = listing.getComment(t, a);
				if (c == null) continue;
				JsonObject o = new JsonObject();
				o.addProperty("offset", off(a));
				o.addProperty("type", t.name().toLowerCase());
				o.addProperty("text", c);
				arr.add(o);
			}
		}
		return arr;
	}

	private JsonArray exportData() {
		JsonArray arr = new JsonArray();
		DataIterator it = currentProgram.getListing().getDefinedData(true);
		while (it.hasNext()) {
			Data d = it.next();
			if (skip(d.getAddress())) continue;
			JsonObject o = new JsonObject();
			o.addProperty("offset", off(d.getAddress()));
			o.addProperty("length", d.getLength());
			o.addProperty("dataType", d.getDataType().getName());
			Symbol s = d.getPrimarySymbol();
			if (s != null && s.getSource() != SourceType.DEFAULT) o.addProperty("label", s.getName());
			String b = bytesAt(d.getAddress(), Math.min(16, d.getLength()));
			if (b != null) o.addProperty("bytes", b);
			arr.add(o);
		}
		return arr;
	}
}
