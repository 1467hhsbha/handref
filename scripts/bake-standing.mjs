// 离线算出大袖衫、浴衣站好的布形（src/garment/standing/），需要 WebGPU 显卡。说明见 src/garment/standing.ts。
import { runnerImport } from 'vite';

const { module } = await runnerImport('/bench/standing.ts');
await module.bakeStanding();
// Dawn 的设备一直开着，进程不会自己结束
process.exit();
