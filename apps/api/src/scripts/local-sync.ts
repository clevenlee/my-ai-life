import { triggerSync } from '../services/sync.service.ts';

const rebuild = process.argv.includes('--rebuild');
const result = await triggerSync({ rebuild });
if (result.status === 'failed') {
  console.error(`❌ 本地同步失败: ${result.message}`);
  process.exit(1);
}
console.log(`✅ ${result.message}`);
