/** 收到的参数先认一遍：模型填的什么样子都有。 */
import { refuse } from './store.js';

export const textOf = (value) => typeof value === 'string' ? value.trim() : '';
export const listOf = (value, what) => {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.some((item) => textOf(item) === '')) refuse(`${what} must be a list of texts`);
	return value.map(textOf);
};
