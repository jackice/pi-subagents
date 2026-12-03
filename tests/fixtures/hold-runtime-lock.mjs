// 测试夹具：在独立进程中持有一段运行时长锁，用于验证 runner claim 的退避重试。
import { withRuntimeLock } from '../../src/runtime/lock.ts';

const [agentDir, holdMs] = process.argv.slice(2);
withRuntimeLock(agentDir, () => {
  process.stdout.write('locked\n');
  const end = Date.now() + Number(holdMs ?? 300);
  while (Date.now() < end) {
    // 临界区必须同步且短；这里只用于制造可复现的 contention 窗口。
  }
});
