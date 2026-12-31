/** 意图库的入口，核心里都从 #intent 取。那个包单独发布以后，把 package.json 里的 #intent 改成它的名字、加进依赖，这个文件就用不着了。 */
export * from '../../intent/index.js';
