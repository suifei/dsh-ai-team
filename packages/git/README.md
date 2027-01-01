# @suifei/git-workbench

几个人（或者几个智能体）同时在一个本地仓库里干活，互不打扰，也不打扰仓库的主人。

```js
import { Repo } from '@suifei/git-workbench';

const probe = await Repo.inspect(root);                      // 这个目录能不能用，主分支是哪个
if (!probe.ready) throw new Error(probe.why);

const repo = new Repo(root, { main: probe.main });
await repo.cleanup();                                        // 上次断在中途留下的，先收拾好

const copy = await repo.open('login');                       // 给这件事开一个目录、一个分支
await writeFile(join(copy.dir, 'login.js'), 'export const login = () => true;\n');
const sha = await copy.commit('登录');

const from = await repo.head();                              // 先在用完就扔的目录里试合并，主分支还没动
const to = await repo.temp(from, async (trial) => {
	const conflicts = await trial.merge(sha, '合并登录');
	return conflicts.length === 0 ? trial.head() : null;     // 在这里跑测试，通过了再说
});
if (to && await repo.advance(from, to)) {                    // 主分支一步到位
	await repo.catchUp();                                    // 主人自己的目录跟着更新，他改过的不碰
	await repo.close('login');
}
```

- **互相看不见改到一半的东西。** 每人一个目录、一个分支，合并好的才进主分支。
- **主人没提交的内容一律不碰。** 改过的、暂存过的、删掉的、新建的都算，正在更新的那一刻又存了一次的也算。
- **哪一步断电都接得上。** 重新打开，改到一半的还在，做到一半的接着做完或者退回去，留下的锁自己清掉。
- **结果不受各人的 git 设置影响。** 不触发钩子、签名和外部工具，提交用的还是他自己的身份。
- 没有依赖，只用到 git 命令本身。

## 准备

`Repo.inspect(root, { list: true })` 在仓库可用时也会返回 `branches`，列出可选的本地分支。

`Repo.inspect(root)` 说这个目录能不能用。不能用时，`code` 是原因的代号，`why` 是英文的一句话：

| `code` | |
|---|---|
| `no_folder` | 目录不存在 |
| `no_git` | 没有安装 git |
| `no_identity` | 没有设置 `user.name` 和 `user.email`，提交不了 |
| `no_repo`、`no_commit` | 还不是仓库；是仓库，但是一次都没有提交过。这两种可以用 `Repo.create` 建好 |
| `too_wide` | 是整个用户目录或者整个磁盘，不该建成一个仓库 |
| `not_top` | 在别的仓库的子目录里，`top` 是那个仓库 |
| `unusable` | 有仓库，但是 git 不肯用：坏了，或者是别的用户建的。`why` 里有 git 的原话 |
| `no_main` | 看不出哪个是主分支，`branches` 里有可以选的，问清楚以后传 `{ main }` |
| `main_gone` | 你说的主分支没有 |
| `main_elsewhere` | 主分支正在另一个目录里开着，`at` 是哪个目录 |

`Repo.preview(root)` 列出首次提交会有哪些文件，什么都不写进项目；看过以后，`Repo.create(root)` 建好仓库，把它们提交一次。已经有提交的仓库，`create` 什么都不动。

自己的东西都在项目里的一个目录下，默认 `.workbench`；分支叫 `work/名字`。想换，每次都传一样的 `{ home, label }`。这个目录一开始就不会被 git 看到，`repo.ignore()` 再把它写进 `.gitignore`，提交到主分支，别人克隆下来也一样。

## 每个人的目录

`repo.open(名字)` 打开一份，没有就从主分支建一份。换人接手、程序重启以后再打开，没提交的内容都还在。

| | |
|---|---|
| `copy.commit(说明)` | 现在的内容全部提交。不写说明就是先存一下 |
| `copy.sync()` | 把最新的主分支合进来，返回要人处理的文件 |
| `copy.contained(运行)` | 在里面跑别的程序，跑完退回原来的内容，返回它动过哪些文件。依赖和缓存（忽略名单里的）不动 |
| `copy.changed(从)`、`copy.diff()` | 改了哪些文件；一共改了什么 |
| `copy.restore(从, 文件)` | 这些文件退回到某个提交时的样子 |
| `copy.reset(提交)`、`copy.restart()` | 全部退回到某个提交；从主分支重新开始，以前做过的留在历史里 |
| `copy.tree()` | 现在内容的编号，编号一样内容就一样 |
| `copy.left` | 上一次保存时收不进提交的文件，和原因。别的都存下来了 |

`repo.close(名字)` 收走，连分支一起删；`{ keep: true }` 会先提交，把分支留着。

### 冲突

`sync()` 有冲突也照样合完、提交，返回哪些文件要人看：

```js
await copy.sync();      // → [{ file: 'a.txt', kind: 'marked' }, { file: 'logo.png', kind: 'both' }]
```

| `kind` | 文件里现在是什么 |
|---|---|
| `marked` | 两边的内容都在，中间有冲突标记，等人改好 |
| `both` | 两边都改了，又没法一行一行合（图片之类）。留的是自己这边的 |
| `deleted_there` | 主分支删了，这边改过。留的是这边的 |
| `deleted_here` | 这边删了，主分支改过。留的是主分支的 |
| `moved` | 两边挪到了不同的地方，都留着 |

除了 `marked`，别的 git 只能先替人选一边，文件里看不出来，所以一定要告诉干活的人。

## 主分支

`repo.temp(提交, 做什么)` 给你一个全新的目录，里面只有那个提交的文件，做完就删。合并、跑测试都在这里做，主分支要么没动，要么已经是试好的结果。

`repo.advance(from, to)` 让主分支从 `from` 前进到 `to`。中间被别人动过，它什么都不做，返回 `false`，重新试一次就行。

`repo.catchUp()` 更新主人自己的目录，返回他改过、所以保持原样的文件。中途出错或者断电，下次再调接着做。他开着别的分支时，什么都不动。

`repo.dirty()` 是他没提交的文件和各自的指纹，指纹变了说明他又改了；`repo.here()` 是他现在开着哪个分支。

由界面请求授权时，把 `await Repo.preview(root, { fingerprints: true })` 返回的快照交给 `Repo.create(root, { expected: 快照 })`。已有提交的项目在预览时保存 `from = await repo.head()` 和 `files = await repo.dirty()`，确认时调用 `repo.take(说明, { from, files })`。确认后清单、内容或基线有变化就重新预览。已经 `git init` 且有暂存内容时，请先手工完成第一次提交。

`repo.take(说明)` 把他没提交的按现在的样子提交到主分支。只有主分支上的内容，别的目录里才看得到，所以开工以前他手上要是有没提交的成果，先给他看 `dirty()`，他同意了再收。同一个文件暂存后又改过、内部目录被强制暂存，或正在解决冲突时会拒绝提交。先自行处理索引，再重试。

还有几个只看不改的：`head`、`contains`、`base`、`touched`、`diff`、`log`，和读文件的 `files`、`read`、`dates`：

```js
const files = await repo.files();                                            // 主分支上每个文件的内容编号
const [readme] = await repo.read(['README.md']);                             // 文件的内容，没有的是 null
const [changed] = await repo.dates(['README.md']);                           // 最后一次改动是什么时候，毫秒
```

## 要知道的

- 同一个仓库，同一时间只能有一个程序这样用它。人类自己的 git、编辑器不受影响。
- git 的锁被别的程序占着时会等，默认最多 10 秒（`patience`）。等不到就报错，错误里的 `lock` 是哪个文件。没有主人的锁自己清掉，清了会叫 `cleared`。人类那边的索引锁是例外：他可能正开着编辑器写提交说明，看不出来，所以只清关机以前留下的。
- 目录里另有一个仓库（里面自己带着 `.git`）时，它的内容收不进提交，`copy.left` 里会有它。没有权限读的文件也一样。
- 提交会等内容真正写到盘上才算完，比平常的 git 命令慢一些：在一台 macOS 笔记本上，一次提交从 12 毫秒变成 28 毫秒。没提交的内容和平常一样，断电时最后几秒写的可能没了。
- 子模块不会替你下载，工作目录里它是空的。
