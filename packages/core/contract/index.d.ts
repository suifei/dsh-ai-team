import type { Library, Model, SessionResult, SessionSpec } from '../index.js';

/** 一条验收。play 是模型怎么回答，check 看宿主做得对不对。 */
export interface Check {
	id: string;
	name: string;
}
export const CHECKS: readonly Check[];

/** 被验收的宿主。 */
export interface Host {
	session(spec: SessionSpec): Promise<SessionResult>;
	library: Library;
	/** 模型名 → 交给 session 的 spec.model。 */
	model(name: string): Model;
	close?(): void | Promise<void>;
}
/** url 是假模型服务的地址（到 /v1 为止），models 是会用到的模型名。 */
export type MakeHost = (about: { url: string; models: string[] }) => Host | Promise<Host>;

/** 把每一条都登记成一个测试。test 是测试框架的 test(名字, 函数)。except：确实做不到的，写明原因。 */
export function contract(test: (name: string, run: (t?: { skip?(why?: string): void }) => Promise<void>) => unknown, make: MakeHost, options?: { except?: Record<string, string> }): void;
/** 单独验一条。通过就正常返回，不通过就抛错。 */
export function verify(check: Check, make: MakeHost): Promise<void>;

/** 一步回答。 */
export interface Reply {
	text?: string;
	think?: string;
	calls?: { name: string; args?: object | string }[];
	finish?: string;
	usage?: object;
	/** HTTP 状态码。写了就是出错，message 和 code 是错误内容。 */
	status?: number;
	message?: string;
	code?: string;
	/** 已经开始回答了才报的错：状态码是 200，回答到一半变成一句错误。 */
	broken?: string;
	/** 等它完成了再回答。 */
	hold?: Promise<unknown>;
}
/** 假的模型服务，按剧本回答，记下收到的每一次请求。plays：模型名 → 剧本。 */
export function modelServer(plays: Record<string, (request: any, n: number) => Reply | Promise<Reply>>): Promise<{ url: string; asked: Record<string, any[]>; close(): Promise<void> }>;
