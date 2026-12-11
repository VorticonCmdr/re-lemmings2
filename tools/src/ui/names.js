/**
 * Display names shared by the inspector and the port's page.
 */

/** docs/lemmings_2_level_file_format.txt Appendix B (style index order) */
export const TRIBES = ['Classic', 'Beach', 'Cavelems', 'Circus', 'Egyptian', 'Highland', 'Medieval', 'Outdoor', 'Polar', 'Shadow', 'Space', 'Sports']

/** a signature colour per tribe (UI chips only, not game data) */
export const TRIBE_COLORS = ['#5876ff', '#f2c94c', '#b9824f', '#ff5d6c', '#e8bd6e', '#3fae6e', '#9aa3b5', '#7ac74f', '#9fe3ff', '#a07bff', '#5664e0', '#ff9f43']

/**
 * The skill names in skill-id order, as L2.RKO stores them (13-byte records, 'WALKER' ..
 * 'BLOCKER'; id N = PROCESS.RKO lemming state N, see docs/lemmings_2_exe_rko_analysis_plan.md).
 */
export const SKILL_NAMES = [
  'Walker', 'Jumper', 'Runner', 'Filler', 'Ballooner', 'Archer', 'Attractor', 'Bomber', 'Scooper', 'Hopper',
  'Skater', 'Kayak', 'Swimmer', 'Roller', 'Magic Carpet', 'Club Basher', 'Thrower', 'Digger', 'Climber', 'Builder',
  'Basher', 'Miner', 'Floater', 'Laser Blaster', 'Exploder', 'Magno Booter', 'Bazooka', 'Spearer', 'Fencer', 'Stomper',
  'Skier', 'Stacker', 'Pole Vaulter', 'Mortar', 'Platformer', 'Diver', 'Flame Thrower', 'Super Lemming', 'Surfer', 'Planter',
  'Parachuter', 'Slider', 'Rock Climber', 'Jet Pack', 'Shimmier', 'Roper', 'Twister', 'Sand Pourer', 'Glue Pourer', 'Icarus Wings',
  'Hang Glider', 'Blocker',
]

export const skillName = (id) => SKILL_NAMES[id] ?? `Skill ${id}`
