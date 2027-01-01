/** Jet brightness of a hole: the gas it accretes, plus what a flare has just brought. */
export function jetPower(viscosityAlpha: number, density: number, gasLeft: number, flare: number) {
  return (0.3 + 1.8 * viscosityAlpha) * density * gasLeft + 0.5 * flare;
}
