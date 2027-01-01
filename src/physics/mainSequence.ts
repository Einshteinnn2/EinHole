/**
 * Effective temperature of a main-sequence star from its mass (solar masses).
 * Source: Pecaut & Mamajek 2013, https://doi.org/10.1088/0067-0049/208/1/9,
 * the authors' updated table "EEM_dwarf_UBVIJHK_colors_Teff", version 2022.04.16.
 */
const TABLE: readonly (readonly [mass: number, teff: number])[] = [
  [0.079, 2380], [0.102, 2810], [0.162, 3060], [0.23, 3210], [0.37, 3430], [0.44, 3560], [0.5, 3660],
  [0.57, 3850], [0.64, 4100], [0.7, 4440], [0.78, 4830], [0.88, 5270], [1, 5770], [1.08, 5990],
  [1.21, 6280], [1.33, 6550], [1.5, 7020], [1.75, 7400], [2.18, 9700], [2.75, 10700], [3.38, 12300],
  [4.7, 15700], [7.3, 20600], [17.7, 31400], [59, 44900]
];

export function mainSequenceTemperature(mass: number): number {
  const i = TABLE.findIndex(([m]) => m >= mass);
  if (i === 0) return TABLE[0]![1];
  if (i < 0) return TABLE[TABLE.length - 1]![1];
  const [m0, t0] = TABLE[i - 1]!;
  const [m1, t1] = TABLE[i]!;
  return t0 + (t1 - t0) * Math.log(mass / m0) / Math.log(m1 / m0);
}
