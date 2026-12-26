/** 袖长原来只有两档，换成手臂上的位置：短袖到上臂的四分之三。大衣、羽绒服不可调，一律最长 */
const OLD_SLEEVES: Record<string, number> = { short: 0.75, long: 2 };

/** 返回是否有改动 */
export function sleevePosition(target: { sleeve: number }, adjustable = true): boolean {
  if (typeof target.sleeve === 'number') return false;
  target.sleeve = OLD_SLEEVES[adjustable ? target.sleeve : 'long'];
  return true;
}
