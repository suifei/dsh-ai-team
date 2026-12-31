/**
 * 工具的参数：怎么写说明，怎么收。
 * 宿主不一定检查参数，有的把什么都当文字传过来，所以都在这里收：写法不同、意思清楚的换过来；缺的、多的、看不懂的一次说全，退回去重填。
 * 多写的也要退：悄悄丢掉，模型会以为那件事已经办了。
 */
/** 没有说明就不带这一项。值是 undefined 的字段写不成 JSON，有的宿主会因此拒绝整个会话。 */
const about = (schema, description) => (description === undefined ? schema : { ...schema, description });
export const text = (description) => about({ type: 'string' }, description);
export const integer = (description) => about({ type: 'integer' }, description);
export const boolean = (description) => about({ type: 'boolean' }, description);
export const choice = (values, description) => about({ type: 'string', enum: values }, description);
export const list = (description, items = { type: 'string' }) => about({ type: 'array', items }, description);
export const params = (properties, required = Object.keys(properties), description) => about({ type: 'object', properties, required, additionalProperties: false }, description);

const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const blank = (value) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
/** 有的模型把列表和对象又包成一段 JSON 文字。 */
const opened = (value) => { if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) return value; try { return JSON.parse(value); } catch { return value; } };
/** 编号写成 3、"3"、"#3"、"agreement 3"、“共识 3” 都认；写了两个数就不猜。 */
function wholeNumber(value) {
	if (typeof value === 'number') return Number.isInteger(value) ? value : undefined;
	if (typeof value !== 'string') return undefined;
	if (/^\s*[+-]?\d+\s*$/.test(value)) return Number(value);
	const found = /[.．]\d/.test(value) ? [] : value.match(/\d+/g) ?? [];
	return found.length === 1 ? Number(found[0]) : undefined;
}
/** 每种类型：叫什么，怎么收。收不了就返回 undefined。 */
const TAKE = {
	string: ['text', (value) => typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined],
	integer: ['a whole number', wholeNumber],
	boolean: ['true or false', (value) => ({ true: true, false: false })[String(value).trim().toLowerCase()]],
	array: ['a list', (value) => { const out = opened(value); return Array.isArray(out) ? out : [out]; }],
	object: ['a set of fields', (value) => { const out = opened(value); return isMap(out) ? out : undefined; }],
};

/** 照工具说明收参数，返回收好的。不对的地方写进 faults。可以不填的，空着就是没填；文字例外，空文字是要清掉它。 */
export function take(schema, value, faults, at = '') {
	const [what, how] = TAKE[schema.type];
	let got = how(value);
	if (schema.enum && got !== undefined) got = schema.enum.find((one) => one === got.trim().toLowerCase());
	if (got === undefined) { faults.push(`${at || 'the whole call'} must be ${schema.enum ? `one of ${schema.enum.join(', ')}` : what}`); return undefined; }
	if (schema.type === 'array') return got.map((item, index) => take(schema.items, item, faults, `${at}[${index}]`));
	if (schema.type !== 'object') return got;
	const name = (key) => at ? `${at}.${key}` : key, own = schema.properties, out = {};
	for (const [key, sub] of Object.entries(own)) {
		if (!blank(got[key])) out[key] = take(sub, got[key], faults, name(key));
		else if (schema.required.includes(key)) faults.push(`${name(key)} is missing`);
		else if (typeof got[key] === 'string' && sub.type === 'string' && !sub.enum) out[key] = '';
	}
	for (const key of Object.keys(got)) {
		if (Object.hasOwn(own, key) || blank(got[key])) continue;
		const inside = Object.keys(own).find((one) => Object.hasOwn(own[one].properties ?? {}, key));
		faults.push(`there is no field ${name(key)} (${inside ? `put it into ${name(inside)}` : `the fields are ${Object.keys(own).join(', ') || 'none'}`})`);
	}
	return out;
}
/** 退回去时说的话。 */
export const refusal = (faults) => `Not carried out: ${faults.join('; ')}. Correct this and submit the whole call again.${faults.some((fault) => fault.endsWith(' is missing')) ? ' Inside a text, write double quotes as \\" or use “ ” instead; otherwise everything after them is lost.' : ''}`;
