'use strict';

// 两趟手动双面的第二面纸张对齐。
//
// 实测（HP LaserJet P1106，面朝下出纸）：第一面按奇数页升序打印 1,3,5 后，
// 出纸堆叠从上到下是 5,3,1。用户按固定提示“已打印面朝下、方向不变”把这一叠
// 放回纸盒后，先被吸进去的是最上面的第 5 页。所以第二面不能机械地直接送 [4,2]：
// 那会让 4 印在第 5 页背面、2 印在第 3 页背面、第 1 页背面空白。
//
// 以每张纸的『正面奇数页』为准：正面 o 的背面应是 o+1（如果它在所选偶数页里）；
// 否则这一张背面应为空白。第二面作业按正面从大到小的物理走纸次序发出，
// 用 0 表示一张与所选页同尺寸的白色对齐页。完整连续的双面 1..6 仍是 6,4,2；
// 1..5 则是 空白,4,2，实际得到 1→2、3→4、5→空白，而不是 1→空白、3→2、5→4。
// 未配到任何前面的所选偶数页仍放在末尾打印，保证选择范围不丢页。
function buildDuplexBackPlan(oddAsc, evenDesc) {
  const odd = Array.from(new Set(oddAsc)).sort((a, b) => a - b);
  const even = Array.from(new Set(evenDesc)).sort((a, b) => b - a);
  const unused = new Set(even);
  const plan = [];
  for (let i = odd.length - 1; i >= 0; i--) {
    const partner = odd[i] + 1;
    if (unused.has(partner)) { plan.push(partner); unused.delete(partner); }
    else plan.push(0); // 0 = blank alignment page
  }
  for (const e of even) if (unused.has(e)) plan.push(e);
  return plan;
}

module.exports = { buildDuplexBackPlan };
