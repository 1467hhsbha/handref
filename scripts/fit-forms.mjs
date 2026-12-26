// 离线生成下半身与全身人台：用 Vite 的模块运行器在 Node 中执行 bench/legs.ts、bench/body.ts（可直接引用 src 下的 TypeScript 模块）。
// 需要先准备 bench/data/makehuman/，见 bench/human.ts。
import { runnerImport } from 'vite';

const { module: legs } = await runnerImport('/bench/legs.ts');
await legs.generateLegs();
// 全身人台沿用刚写好的 legs.json，所以在它之后才加载
const { module: body } = await runnerImport('/bench/body.ts');
await body.generateBody();
