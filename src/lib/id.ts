/**
 * 可读 id：'crd_lq3f8x2k9a' / 'lib_...' / 'view_...' / 'vi_...'。
 *
 * 为什么不用 crypto.randomUUID()：
 * 1. 调试时一眼能看出类型（卡片 / 主库 / 视图 / 视图项）；
 * 2. IndexedDB 键短，导出 JSON 也更小；
 * 3. 迁移 / 日志里前缀可以当类型断言用。
 *
 * 唯一性：时间戳 36 进制 + 8 位随机 36 进制，同毫秒碰撞概率可忽略；
 * 仍加一个进程内自增计数器兜底（同一毫秒连续创建时保证不同）。
 */

export type IdPrefix = 'crd' | 'lib' | 'view' | 'vi' | 'bind' | 'wgt' | 'blk' | 'tbl' | 'fold' | 'asset' | 'st' | 'tpl';

let counter = 0;

export function newId(prefix: IdPrefix = 'crd'): string {
  const time = Date.now().toString(36);
  const random = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  counter = (counter + 1) % 1296;
  return `${prefix}_${time}${counter.toString(36).padStart(2, '0')}${random}`;
}