export interface WheelSlice {
  id: string;
  label: string;
  lines: readonly string[];
  weight: number;
  bg: string;
  textColor: string;
  moneyDelta: number;
  pointsDelta: number;
  /** Reward delta applied ON TOP of the -1 spin consumption. */
  toursRewardDelta: number;
  creditLabel: string;
}

// 9 visually equal slices (40 deg each) in the exact requested order,
// alternating midnight blue, yellow, and white.
export const WHEEL_SLICES: readonly WheelSlice[] = [
  {
    id: 'neant',
    label: 'Néant',
    lines: ['Néant'],
    weight: 45,
    bg: '#070E24',
    textColor: '#FFFFFF',
    moneyDelta: 0,
    pointsDelta: 0,
    toursRewardDelta: 0,
    creditLabel: 'Aucun gain',
  },
  {
    id: 'pts3',
    label: '3 points Fils',
    lines: ['3 points', 'Fils'],
    weight: 20,
    bg: '#FACC15',
    textColor: '#070E24',
    moneyDelta: 0,
    pointsDelta: 3,
    toursRewardDelta: 0,
    creditLabel: '+3 points Fils',
  },
  {
    id: 'fcfa500',
    label: '500 FCFA',
    lines: ['500', 'FCFA'],
    weight: 5,
    bg: '#FFFFFF',
    textColor: '#070E24',
    moneyDelta: 500,
    pointsDelta: 0,
    toursRewardDelta: 0,
    creditLabel: '+500 FCFA',
  },
  {
    id: 'minus1',
    label: '-1 tour',
    lines: ['-1 tour'],
    weight: 7,
    bg: '#070E24',
    textColor: '#FFFFFF',
    moneyDelta: 0,
    pointsDelta: 0,
    toursRewardDelta: -1,
    creditLabel: '-1 tour',
  },
  {
    id: 'pts10',
    label: '10 points Fils',
    lines: ['10 points', 'Fils'],
    weight: 12,
    bg: '#FACC15',
    textColor: '#070E24',
    moneyDelta: 0,
    pointsDelta: 10,
    toursRewardDelta: 0,
    creditLabel: '+10 points Fils',
  },
  {
    id: 'plus2',
    label: '+2 tours',
    lines: ['+2 tours'],
    weight: 4,
    bg: '#FFFFFF',
    textColor: '#070E24',
    moneyDelta: 0,
    pointsDelta: 0,
    toursRewardDelta: 2,
    creditLabel: '+2 tours',
  },
  {
    id: 'fcfa1000',
    label: '1000 FCFA',
    lines: ['1000', 'FCFA'],
    weight: 2.5,
    bg: '#070E24',
    textColor: '#FFFFFF',
    moneyDelta: 1000,
    pointsDelta: 0,
    toursRewardDelta: 0,
    creditLabel: '+1000 FCFA',
  },
  {
    id: 'minus2',
    label: '-2 tours',
    lines: ['-2 tours'],
    weight: 4,
    bg: '#FACC15',
    textColor: '#070E24',
    moneyDelta: 0,
    pointsDelta: 0,
    toursRewardDelta: -2,
    creditLabel: '-2 tours',
  },
  {
    id: 'fcfa10000',
    label: '10 000 FCFA',
    lines: ['10 000', 'FCFA'],
    weight: 0.5,
    bg: '#FFFFFF',
    textColor: '#070E24',
    moneyDelta: 10000,
    pointsDelta: 0,
    toursRewardDelta: 0,
    creditLabel: '+10 000 FCFA',
  },
] as const;

export const EXACT_SLICE_PERMILLE: readonly number[] = WHEEL_SLICES.map((s) =>
  Math.round(s.weight * 10)
); // [450, 200, 50, 70, 120, 40, 25, 40, 5] => sum = 1000

export function randomUnit(): number {
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    return arr[0] / 4294967296;
  }
  return Math.random();
}

export function pickWeightedSliceIndex(): number {
  // Exact integer draw in [0, 999] matching:
  // Néant 45%, 3 pts 20%, 10 pts 12%, -1 tour 7%, -2 tours 4%,
  // +2 tours 4%, 500 FCFA 5%, 1000 FCFA 2.5%, 10 000 FCFA 0.5%
  const target = Math.floor(randomUnit() * 1000);
  let cumulative = 0;
  for (let i = 0; i < EXACT_SLICE_PERMILLE.length; i += 1) {
    cumulative += EXACT_SLICE_PERMILLE[i];
    if (target < cumulative) {
      return i;
    }
  }
  return 0;
}

export function simulateSpins(count = 100): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const slice of WHEEL_SLICES) {
    counts[slice.id] = 0;
  }
  for (let i = 0; i < count; i += 1) {
    const idx = pickWeightedSliceIndex();
    const id = WHEEL_SLICES[idx].id;
    counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}
