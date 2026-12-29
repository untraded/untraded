// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Our own silhouettes of the CS2 arsenal: flat plates with gaps and windows, like a stencil. Drawn
// from scratch, no game asset. Every drawing is 64 units high and stands on the line y = 62; the
// long guns share one scale (about 0.22 unit per millimetre) and point right, so at equal height an
// AWP is longer than an AK. Handguns, grenades and tools are enlarged to fill the height.

export type ArsenalKey =
  | "ak47"
  | "m4"
  | "awp"
  | "deagle"
  | "pistol"
  | "smg"
  | "smoke"
  | "flash"
  | "he"
  | "molotov"
  | "bomb"
  | "knife"
  | "headshot";

export interface Silhouette {
  viewBox: string;
  width: number;
  height: number;
  /** One compound path, to fill with the even-odd rule. */
  d: string;
}

const ARSENAL: Record<ArsenalKey, Silhouette> = {
  ak47: {
    viewBox: "0 0 198 64",
    width: 198,
    height: 64,
    d: "M45.5 15.5L11 20.5V46L36 31H45.5ZM8.5 20.9L5 21.5L2 25L4.8 47.5H8.5ZM48 15L52 11H90.5L94 7.5H101L103 9.5V25.5L100 28.5H75V38L72.5 40.5H61.5L58 51L55.5 52.5L45.5 49.8L45 47L52 31.5L48 28.5ZM54 15.5H91V19.5H86V17.5H82V19.5H69L66.5 17.5H54ZM64 31.5H66.7L65.7 36H68.2L70 31.5H72V37.5H62ZM77 31H96C97 39.5 101.5 47 110 53L94.5 62C84 53.5 78 43.5 77 31ZM85.5 36H88.5C90 43 93 49 98.5 53.8L96.3 55.2C90.5 50 87 44 85.5 36ZM105 18H137L139 20V25L135.5 28.5H110L105 26ZM105 10L107.5 8H135L139 10.5V15.5H105ZM141 9.5H155L161 17H169L171.5 11V4H176.5V11L179 17H187V15.5H193L196.5 23.5H187V22.5H141V17.5H152V14.5H141Z",
  },
  m4: {
    viewBox: "0 0 218 64",
    width: 218,
    height: 64,
    d: "M2 17L4 15H37V24H31L14 40L12 44H5L2 41ZM8 25H22.5L8 38.5ZM39.5 16.5H50V22.5H39.5ZM52 14L55 10.5V5L57 3H89L95 12H100V26L97.5 28.5V33.5H78V38L76 40H66L62.5 51.5L60 53L52 50.5L51.5 48L57.5 31.5L52 27.5ZM62 7.5H86L89 12H60.5ZM78 16.5H93V20.5H78ZM68.5 31H70.6L69.8 35H72L73.2 31H75V37H66.7ZM80 36H97C98 44.5 100 52 103 58L87 62C83.5 54 81 46 80 36ZM85.5 41H95.5L96 44H86ZM87.2 49H97.2L98 52H88ZM102.5 12H138L140 14V25L137 28H105L102.5 25.5ZM108 18.5H115V21.5H108ZM118 18.5H125V21.5H118ZM128 18.5H135V21.5H128ZM142.5 17.5H146L150 5H154L155.5 17.5H163V22.5H142.5ZM165 13.5H170V26.5H165ZM172.5 13H213.5L216 15.5V24.5L213.5 27H172.5Z",
  },
  awp: {
    viewBox: "0 0 256 64",
    width: 256,
    height: 64,
    d: "M62 30V24L65 21H78V14.5H75L69 18H58L56 16V5.5L58 3.5H69L75 7H84V2H93V7H101L109 2H129L131 4V17L129 19H109L102 14.5V21H120L124 24H164L166 25H238V30ZM82 14.5H98V21H82ZM124 5H126.5V16H124ZM62.5 6.5H65V15H62.5ZM90 24H108V27H90ZM240.5 22H244V32H240.5ZM246.5 22H254V32H246.5ZM10.5 26H42L49 32.5H150L154 36L148 42.5H108L105.5 45H88.5V48L86 50.5H73.5L70.5 60L68 62H59L52 55H40L28 60L25 62H10.5ZM15 34H37L40.5 37.5H15ZM49 38H61.5L57.5 49.5H46L43.5 46.5ZM77.5 40.5H81L80 45H82.5L84.5 40.5H86V47.5H75ZM8 26H6L3 29V59L6 62H8ZM91 47.5H105V52.5L102 55.5H91Z",
  },
  deagle: {
    viewBox: "0 0 107 64",
    width: 107,
    height: 64,
    d: "M4 9L7 6H57L60 9H66L69 6H78L81 9H87L90 6H94V4H99V6H103L105 8V17L98.5 24H4V17L1.5 15V11ZM10 11H12.5V20H10ZM15.5 11H18V20H15.5ZM21 11H23.5V20H21ZM34 10H51V14H100V16.5H34ZM4 26.5H94L88 32.5H62V41.5L59 44.5H36L31.8 62H7L5 60L11 37L1.5 30ZM39.5 33H45L44 39H47L49.5 33H57.5V40H37.5ZM16.5 38H29L25.3 53.5H12.8Z",
  },
  pistol: {
    viewBox: "0 0 90 64",
    width: 90,
    height: 64,
    d: "M4 13L6 11H9V9H13V11H77V9H81V11L85 14V24H4ZM10 14.5H12.5V20.5H10ZM15 14.5H17.5V20.5H15ZM20 14.5H22.5V20.5H20ZM39 14H53V18H39ZM2 26.5H85V32H80V30H77V32H73V30H70V32H57V42L53.5 45.5H34L29.3 62H6L4.5 60.5L11 38L2 30ZM37 32.5H41.5L40.5 38.5H43.5L46 32.5H53V41H35ZM15 41H27.5L26.6 44H14.1ZM13.2 47H25.7L24.8 50H12.3ZM11.4 53H23.9L23 56H10.5Z",
  },
  smg: {
    viewBox: "0 0 116 64",
    width: 116,
    height: 64,
    d: "M2 13H32.5V17.5H7V34L32.5 23.5V28.5L7 39.5H2ZM35 11L37 9H41V6H46V9H94V6H99V9L102 12V25L99 28H97L95 41H87L85 28H75V38L73 40H48.5L45.5 50.5L43 52L35 49.5L34.5 47L39.5 31L35 27ZM56 14.5H74V18.5H56ZM84 14.5H88L82 22H78ZM92.5 14.5H96.5L90.5 22H86.5ZM51.5 31H54L53.3 35H55.7L57.5 31H60V37H49.5ZM62.5 42.5H74L76 62H64.5ZM66.5 47H71.7L72.1 50.5H66.9ZM104 15H114V21.5H104Z",
  },
  smoke: {
    viewBox: "0 0 48 64",
    width: 48,
    height: 64,
    d: "M8 22L11 19H35L38 22V29H8ZM8 32H27L10 49H8ZM31.2 32H38V49H14.2ZM8 52H38V59L35 62H11L8 59ZM14 2H33L45 14V38L41 35V16L33 8V16.5H14ZM7.5 4A5.5 5.5 0 1 0 7.6 4ZM7.5 7A2.5 2.5 0 1 0 7.6 7Z",
  },
  flash: {
    viewBox: "0 0 48 64",
    width: 48,
    height: 64,
    d: "M9 18H35L38 21V25L35 28H9L6 25V21ZM9 52H35L38 55V59L35 62H9L6 59V55ZM9 30.5H35V49.5H9ZM16 32.6A3 3 0 1 0 16.1 32.6ZM28 32.6A3 3 0 1 0 28.1 32.6ZM16 41.4A3 3 0 1 0 16.1 41.4ZM28 41.4A3 3 0 1 0 28.1 41.4ZM14 2H33L45 14V37L41 34V16L33 8V15.5H14ZM7.5 4A5.5 5.5 0 1 0 7.6 4ZM7.5 7A2.5 2.5 0 1 0 7.6 7Z",
  },
  he: {
    viewBox: "0 0 58 64",
    width: 58,
    height: 64,
    d: "M17 19H35L44 25L49 34V38H3V34L8 25ZM3 41H49V46L44 55L35 62H17L8 55L3 46ZM17 2H37L55.5 20.5V42L51.5 37V22L37 8V16.5H17ZM8.5 4A5.5 5.5 0 1 0 8.6 4ZM8.5 7A2.5 2.5 0 1 0 8.6 7Z",
  },
  molotov: {
    viewBox: "0 0 44 64",
    width: 44,
    height: 64,
    d: "M23.5 .5C24.5 6 33 9 32 15.5C31.6 18 30 20 27.5 21H17C13 19.5 11 16.5 12 12.5C12.6 10 14.3 8.5 14.5 5.5C17 7 18.3 9 18.5 11C21.5 8.5 24 5 23.5 .5ZM16 23.5H28V31L37 40V44H7V40L16 31ZM7 47H37V59L34 62H10L7 59ZM12 50H15V57H12Z",
  },
  bomb: {
    viewBox: "0 0 92 64",
    width: 92,
    height: 64,
    d: "M6 5L9 2H27L30 5V13H6ZM34 5L37 2H55L58 5V13H34ZM62 5L65 2H83L86 5V13H62ZM2 18.5L5 15.5H87L90 18.5V46.5L87 49.5H5L2 46.5ZM8 21.5H46V34H8ZM13 26H20V29.5H13ZM23.5 26H30.5V29.5H23.5ZM34 26H41V29.5H34ZM8 38.5H36V41.5H8ZM40 37.5H46V43.5H40ZM53 21H61V28H53ZM64.5 21H72.5V28H64.5ZM76 21H84V28H76ZM53 31.5H61V38.5H53ZM64.5 31.5H72.5V38.5H64.5ZM76 31.5H84V38.5H76ZM53 42H84V45H53ZM6 52H30V59L27 62H9L6 59ZM34 52H58V59L55 62H37L34 59ZM62 52H86V59L83 62H65L62 59Z",
  },
  knife: {
    viewBox: "0 0 148 64",
    width: 148,
    height: 64,
    d: "M55.5 17H104L118 23.5L146 28L135 38.5L120 46H61L55.5 40.5ZM64 23H99L106 26.5H64ZM48 10H50.5L53 12.5V51.5L50.5 54H48ZM2 22L6 18H45.5V42H42L39 46H32L29 42H25L22 46H15L12 42H6L2 38ZM12 23H15.5L12.5 35H9ZM23 23H26.5L23.5 35H20ZM34 23H37.5L34.5 35H31Z",
  },
  headshot: {
    viewBox: "0 0 52 64",
    width: 52,
    height: 64,
    d: "M4 32V17L18 3H34L36.3 5.3L29 12.6A6 6 0 1 0 31.4 15L38.7 7.7L48 17V32H42L39 29H13L10 32ZM12.5 32H39.5L42 34.5V48L33 57V62H19V57L10 48V34.5ZM15 37H37V42.5H29L26 39.5L23 42.5H15Z",
  },
};

/** Set the height with `className` (`h-6 w-auto`); the colour is the text's. */
export function Arsenal({ name, className }: { name: ArsenalKey; className?: string }) {
  const { viewBox, width, height, d } = ARSENAL[name];
  return (
    <svg
      viewBox={viewBox}
      width={width}
      height={height}
      className={className}
      fill="currentColor"
      aria-hidden="true"
    >
      <path fillRule="evenodd" d={d} />
    </svg>
  );
}

// Weapon names as the demo's kill events write them. Shotguns have no drawing of their own: the
// compact one stands for them.
const BY_WEAPON = new Map<string, ArsenalKey>(
  Object.entries({
    ak47: "ak47",
    galilar: "ak47",
    sg556: "ak47",
    m249: "ak47",
    negev: "ak47",
    m4a1: "m4",
    m4a1_silencer: "m4",
    famas: "m4",
    aug: "m4",
    awp: "awp",
    ssg08: "awp",
    scar20: "awp",
    g3sg1: "awp",
    deagle: "deagle",
    revolver: "deagle",
    glock: "pistol",
    usp_silencer: "pistol",
    hkp2000: "pistol",
    p250: "pistol",
    fiveseven: "pistol",
    tec9: "pistol",
    cz75a: "pistol",
    elite: "pistol",
    mac10: "smg",
    mp9: "smg",
    mp7: "smg",
    mp5sd: "smg",
    ump45: "smg",
    p90: "smg",
    bizon: "smg",
    nova: "smg",
    xm1014: "smg",
    mag7: "smg",
    sawedoff: "smg",
    smokegrenade: "smoke",
    flashbang: "flash",
    hegrenade: "he",
    inferno: "molotov",
    molotov: "molotov",
    incgrenade: "molotov",
    planted_c4: "bomb",
    c4: "bomb",
    bayonet: "knife",
  } satisfies Record<string, ArsenalKey>),
);

/** The closest silhouette for a kill's weapon, or null (Zeus, fall, unknown name). */
export function arsenalKey(weapon: string): ArsenalKey | null {
  const name = weapon.toLowerCase().replace(/^weapon_/, "");
  if (name.startsWith("knife")) return "knife";
  return BY_WEAPON.get(name) ?? null;
}
