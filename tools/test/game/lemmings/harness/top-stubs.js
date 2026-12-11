/** Stub specs for the family-top tests (see machine.js STD_STUBS for the format). */

/** DrawPointList: CF and AL depend on the inputs (the POLE VAULTER stores both, DrawLemmSprites 0xB61). */
export const DRAW_POINT_LIST_STUB = {
  in: ['ax', 'bx', 'cx', 'dx', 'si'],
  fn: (m, { ax, bx, cx, dx }) => ({ cf: (bx ^ cx ^ dx) & 1, ax: (ax ^ (cx << 3) ^ dx) & 0xffff }),
}
