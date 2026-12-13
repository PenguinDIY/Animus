import type { Server } from 'node:http';
import type { AnimusKernel } from './kernel.js';

export interface ApiServerOptions {
  /** 已创建的内核实例 */
  kernel: AnimusKernel;
  /** 面板静态目录；传 null 则只提供 API */
  publicDir?: string | null;
  logger?: Partial<Console>;
  /** 单条消息最大长度，默认 8000 */
  maxMessageLength?: number;
}

/** 创建 HTTP/SSE 适配层，返回尚未 listen 的 Server。 */
export declare function createApiServer(options: ApiServerOptions): Server;
