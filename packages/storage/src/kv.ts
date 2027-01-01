/**
 * 统一本地键值存储实现与类型安全门面。
 *
 * 用于收拢分散在各组件与核心模块中的 `window.localStorage` 调用，
 * 提供命名空间、配额安全容错、SSR/Node 零报错降级与可注入单测能力。
 */

import type { KeyValueStore } from './ports';

/** 纯内存键值存储（用于 Node 单元测试、隐私模式回落与隔离测试）。 */
export class MemoryKeyValueStore implements KeyValueStore {
  private readonly map = new Map<string, string>();

  constructor(initial?: Record<string, string>) {
    if (initial) {
      for (const [k, v] of Object.entries(initial)) {
        this.map.set(k, v);
      }
    }
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  keys(): string[] {
    return Array.from(this.map.keys());
  }

  clear(): void {
    this.map.clear();
  }
}

/** 将标准浏览器 `Storage` 包装为配额安全、永不抛错的 `KeyValueStore`。 */
export class BrowserKeyValueStore implements KeyValueStore {
  private readonly fallback = new MemoryKeyValueStore();
  private readonly storage: Storage | null;
  private readonly prefix: string;

  constructor(storage?: Storage | null, prefix = '') {
    this.prefix = prefix;
    if (storage !== undefined) {
      this.storage = storage;
    } else if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        // 部分 Node / 隐私模式下访问属性本身会抛异常或发警告，捕获后回落内存
        this.storage = globalThis.localStorage ?? null;
      } catch {
        this.storage = null;
      }
    } else {
      this.storage = null;
    }
  }

  private fullKey(key: string): string {
    return this.prefix ? `${this.prefix}${key}` : key;
  }

  getItem(key: string): string | null {
    const k = this.fullKey(key);
    if (this.storage) {
      try {
        return this.storage.getItem(k);
      } catch {
        // 隐私模式或存储受限时回落内存
      }
    }
    return this.fallback.getItem(k);
  }

  setItem(key: string, value: string): void {
    const k = this.fullKey(key);
    if (this.storage) {
      try {
        this.storage.setItem(k, value);
        this.fallback.removeItem(k);
        return;
      } catch {
        // 配额满或隐私模式禁止写盘时保留内存副本，不阻塞主流程
      }
    }
    this.fallback.setItem(k, value);
  }

  removeItem(key: string): void {
    const k = this.fullKey(key);
    this.fallback.removeItem(k);
    if (this.storage) {
      try {
        this.storage.removeItem(k);
      } catch {
        // 忽略隐私模式删除异常
      }
    }
  }

  keys(): string[] {
    const result = new Set<string>();
    const strip = (raw: string) =>
      this.prefix && raw.startsWith(this.prefix) ? raw.slice(this.prefix.length) : raw;

    if (this.storage) {
      try {
        for (let i = 0; i < this.storage.length; i += 1) {
          const k = this.storage.key(i);
          if (k !== null && (!this.prefix || k.startsWith(this.prefix))) {
            result.add(strip(k));
          }
        }
      } catch {
        // 忽略遍历异常
      }
    }
    for (const k of this.fallback.keys()) {
      if (!this.prefix || k.startsWith(this.prefix)) {
        result.add(strip(k));
      }
    }
    return Array.from(result);
  }
}

export function fromWebStorage(storage: Storage, prefix = ''): KeyValueStore {
  return new BrowserKeyValueStore(storage, prefix);
}

/** 创建默认键值存储：有浏览器 `window.localStorage` 时用安全包装，否则用纯内存。 */
export function createDefaultKeyValueStore(): KeyValueStore {
  if (typeof window !== 'undefined') {
    try {
      if (window.localStorage) {
        return new BrowserKeyValueStore(window.localStorage);
      }
    } catch {
      // 回落内存
    }
  }
  return new MemoryKeyValueStore();
}

let defaultKvStore: KeyValueStore | null = null;

export function getDefaultKeyValueStore(): KeyValueStore {
  if (!defaultKvStore) {
    defaultKvStore = createDefaultKeyValueStore();
  }
  return defaultKvStore;
}

export function setDefaultKeyValueStore(store: KeyValueStore | null): void {
  defaultKvStore = store;
}

/**
 * 类型安全的本地 UI / 设备状态读写门面。
 * 收拢布尔开关、字符串偏好与 JSON 结构的容错解析，杜绝组件直接散写 `localStorage`。
 */
export class LocalStateStore {
  readonly kv: KeyValueStore;

  constructor(kv: KeyValueStore = getDefaultKeyValueStore()) {
    this.kv = kv;
  }

  getString(key: string): string | null {
    return this.kv.getItem(key);
  }

  setString(key: string, value: string | null): void {
    if (value === null) {
      this.kv.removeItem(key);
    } else {
      this.kv.setItem(key, value);
    }
  }

  getFlag(key: string, defaultValue = false): boolean {
    const raw = this.kv.getItem(key);
    if (raw === null) return defaultValue;
    return raw === '1' || raw === 'true';
  }

  setFlag(key: string, value: boolean): void {
    this.kv.setItem(key, value ? '1' : '0');
  }

  getJson<T>(key: string, fallback: T): T {
    const raw = this.kv.getItem(key);
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw) as T;
      return parsed === undefined || parsed === null ? fallback : parsed;
    } catch {
      return fallback;
    }
  }

  setJson<T>(key: string, value: T | null): void {
    if (value === null) {
      this.kv.removeItem(key);
      return;
    }
    try {
      this.kv.setItem(key, JSON.stringify(value));
    } catch {
      // 忽略不可序列化对象异常
    }
  }

  remove(key: string): void {
    this.kv.removeItem(key);
  }
}
