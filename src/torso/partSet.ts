/**
 * 人台若干个基本形的集合：每个基本形占一位，存成一个整数。全身人台有四十多个，超出 32 位整数，
 * 所以用双精度浮点能精确表示的 53 位；位运算在低 32 位与高位上分别做。集合要写进类型化数组时用 Float64Array。
 * 布料碰撞每帧要做几十万次，不用慢得多的 BigInt 或 Set
 */
export type PartSet = number;

export const MAX_PARTS = 53;

/** 只含第 i 个基本形的集合 */
export const PART: readonly PartSet[] = Array.from({ length: MAX_PARTS }, (_, i) => 2 ** i);

/** 低 32 位、其余的高位（都是有符号的 32 位整数，只用来做位运算） */
const high = (set: PartSet): number => (set * 2 ** -32) | 0;
const join = (hi: number, lo: number): PartSet => hi * 2 ** 32 + (lo >>> 0);

/** 着色器里的集合是两个 32 位整数（body.wgsl 的 PartSet）：低 32 位、高位 */
export const toWords = (set: PartSet): [lo: number, hi: number] => [set >>> 0, high(set)];
export const fromWords = (lo: number, hi: number): PartSet => join(hi, lo);

/** 两个集合都有的 */
export const common = (a: PartSet, b: PartSet): PartSet => join(high(a) & high(b), a & b);
/** 两个集合合在一起 */
export const union = (a: PartSet, b: PartSet): PartSet => join(high(a) | high(b), a | b);
export const without = (a: PartSet, b: PartSet): PartSet => join(high(a) & ~high(b), a & ~b);
/** 两个集合有没有共同的 */
export const meets = (a: PartSet, b: PartSet): boolean => (a & b) !== 0 || (high(a) & high(b)) !== 0;

/** 集合中编号最小的一个。逐个取出：for (let rest = set; rest; rest -= PART[i]) { const i = firstPart(rest); … } */
export function firstPart(set: PartSet): number {
  const lo = set | 0;
  if (lo) return 31 - Math.clz32(lo & -lo);
  const hi = high(set);
  return 63 - Math.clz32(hi & -hi);
}
