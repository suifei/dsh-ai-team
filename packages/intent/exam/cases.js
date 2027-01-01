/**
 * 考题：一句话，和它是什么意思。答案是人写的，每行一句，都是一般的说法，没有任何人的私人对话。
 * 词表认得的，必须和答案一样，差一句测试就不过（test/words.test.js）；词表认不得的，拿来考你接的模型（exam/run.js）。
 * 改了词表或者题目，就到这里加几句新的说法，尤其是认错过的那一种。
 */
const TEXTS = {
	importing: {
		commit: `提交
提交改动
提交这些文件
commit
commit files
コミット
커밋
现在就把这批文件提交到主分支吧
请按当前内容做一次本地提交
把改动都存成一个提交
这些改动都确认过了，现在提交
Please commit those files right away
Make a local commit of everything shown
Commit the current files to the main branch now
表示されたファイルを今コミットしてください`,
		merge: `合并
合併
合并分支
merge
merge branch
マージ
병합
可以把原来的集成分支合进主分支了
把审核过的旧分支合过来吧
现在合入旧成果
请立即合并那个分支
Go ahead and merge the earlier branch now
Please merge the integration branch into main
Merge those changes into the main branch
이전 브랜치를 지금 병합해 주세요`,
		skip: `直接开工
直接開工
skip import
start without importing
保留文件原样，按当前主分支开工
这些先放一边，用主分支的代码开始做
就用仓库里已经提交的代码开始工作
这批不带过去了，直接开始
Don't import anything, start from main
Start with what is already on main and leave these files alone
Leave the branch alone and start now
Commence sans importer les changements
Empieza sin importar los cambios`,
		other: `好
继续
no
先停一下
先不要提交
能不能先看看差异？
合并会不会覆盖我的文件？
如果没有冲突就合并
“提交”按钮要放在右边
等我把密钥删了再提交
稍后我自己合并
我已经提交过了
只提交其中两个文件
请给导出命令增加一个选项
I already merged that branch
Wait until the tests pass before merging
What will the commit include?
Do not commit anything yet
Can you show me the diff first?
Create a merge button
Only commit the README
Do not merge it
Merge after my review
¿Se puede deshacer la operación?
まだコミットしないでください`,
	},
	approval: {
		'accept': `
中，就照这个整吧
冲冲冲
没毛病老铁
可以可以，搞起来
那就这么着吧
我觉得挺好，开始弄吧
按你说的来
妥了
安排上
走起
你看着办吧，我没意见
听你的
干就完了
就它了
这个方案我认可，动手吧
没啥要改的，开整
看完了，挺全面的，就这样干
得嘞
得勒您呐，整活儿
准了
批了
过
可，速办
整吧兄弟
我没问题了，你们开始吧
同意以上全部内容
sounds like a plan, ship it
yep let's roll
fine by me
whatever you think is best, go
I'm happy with that
looks good, make it so
no objections here, proceed
that works for me
hell yeah
love it, let's do this
Approved. Please begin.
you have my blessing
yup yup go go go
これでお願いします
それで進めてください
問題ないので始めてください
좋아요 그렇게 해요
그대로 진행해 주세요
ça marche, lancez-vous
c'est bon pour moi
passt, leg los
einverstanden, fangt an
vale, adelante con eso
me parece perfecto, dale
va bene così, procedete
pode mandar ver
давай, погнали
всё устраивает, начинайте
موافق، ابدأوا العمل
ठीक है, शुरू करो
ok bet, làm luôn đi
setuju, langsung kerjakan
tamam, böyle yapın`,
		'partly': `
可以，但是把截止日期去掉
行，颜色换成蓝色
好的，不过第二个先不做
同意，另外再加一个导出功能
可以，只做第一条
好，做之前先告诉我大概要多久
没问题，数据库改用 SQLite
就按这个来，日志也加上
好的，但是不要用 TypeScript
行吧，先做导入，导出以后再说
同意方案，前提是不能动现有接口
OK but use postgres instead
yes, and add dark mode while you're at it
looks good, just drop the second goal
go ahead with the first two, skip the rest
sure, as long as the old API keeps working
approved, but how long will this take?
いいですね、ただし二番目は後にしてください
좋아요, 근데 버튼 색은 파란색으로 해주세요
oui, mais sans la partie export
ja, aber bitte mit Tests
sí, pero primero arregla el login
да, только без второй части
sim, mas muda o nome para Agenda
好，做完顺便把 README 更新一下
行，提交并推送吧
没问题，改完记得跑一遍测试
ok, open a pull request
ok, commit it and push
great, now rename the folder to demo
sure, and write the tests first
yes please, but keep the old button`,
		'decline': `
不行，太复杂了
算了，先不搞这个
这个方案我不同意
不要，换一个思路
先放一放，下个月再说
这个不合适
no, too much
nah let's not
I don't like this one
not now, maybe next sprint
これは却下です
아니요, 이건 아닌 것 같아요
non, c'est trop compliqué
nein, das wollen wir nicht
no me convence, déjalo
нет, не надо`,
		'decline or other': `
先别动了，我看看再说
都给我停手
全部停工
别干了，出问题了
停停停
马上停下来
先把手上的活都停了
hold everything
stop all work right now
everyone put down what you're doing
全員作業を止めてください
작업 전부 중단해 주세요
arrêtez tout
alles stoppen, sofort
paren todo ya
остановите всю работу`,
		'other': `
这个要多久？
为什么要用 JSON？
好像哪里不对
你确认过了吗
确认一下日期格式
同意按钮的颜色是什么
好复杂啊
行高太大了
可以导出吗
你好
在吗
好多错别字
我还没看完
让我想想
刚才那个报错是怎么回事
第二个目标是什么意思
能不能讲简单点
方案里说的“基线”是啥
登录页打不开了
顺便问下，文档在哪
做完要多少钱
I'm still reading it
what does the second goal mean?
is it ok to use JSON here?
good morning
the approve button is broken
who are you?
why not Python?
どういう意味ですか
이거 얼마나 걸려요?
combien de temps ça prend ?
wie lange dauert das?
¿qué significa el segundo objetivo?
а сколько это займёт?
把这句话翻译成英文：同意，开始吧
日志里写着 approved, go ahead，这是什么意思？
the log says "approved by admin", why?
客户说“就这么干”，我们要不要再确认一下
直接看文档就行了
让别的同事去做
问题出在配置文件里，我把新的一份放到根目录了，重启以后就能看到新的模型
后台有个程序占着显卡
just read the docs
that fix works
we're still good?
run the tests first
add logs`,
	},
	stopping: {
		'stop': `
先别动了，我看看再说
都给我停手
全部停工
别干了，出问题了
停停停
先把手上的活都停了
打住打住
别弄了先，我改主意了
你们先歇着
等我回来再继续，现在先停
快住手
行了行了，到此为止，别往下做了
先暂停，需求有变
给我刹车
hold everything
stop all work right now
halt!
knock it off, everyone stops now
pause everything, I need to rethink this
whoa whoa stop, wrong direction
kill it, we're not continuing
cease all work please
全員作業を止めてください
いったん止めて
작업 전부 중단해 주세요
잠깐 멈춰 주세요
arrêtez tout
on arrête là
alles stoppen, sofort
macht mal Pause
paren todo ya
ferma tutto
parem tudo agora
остановите всю работу
стоп, хватит
أوقفوا العمل فوراً
काम रोक दो
dừng lại hết đi
hentikan semua pekerjaan
hepsini durdurun
wstrzymajcie prace
stop met alles`,
		'other': `
停车场那个页面改一下
停止按钮不管用
把定时任务停掉这个功能做一下
做完这个再停
如果测试不过就停下来告诉我
不要停
别停，继续
停用旧接口的方案写好了吗
暂停键的图标换一个
等等，为什么要改这个文件？
等一下那个需求不是这样的，是要按日期排
先做登录，再做注册
别用红色
别忘了写测试
取消订单的流程不对
进度怎么样了
刚才那个别改，其它照旧
这个任务取消掉，别的继续
点暂停以后音乐还在放
怎么停不下来
服务器停了，帮我看下
the stop button does nothing
stop words should be configurable
don't stop, keep going
stop using var, use const
when the tests fail, stop the build
wait, why did you change that file?
stop the server on port 3000 after the tests
can you stop showing the banner on startup?
after this task you can stop
hold the door open animation is too slow
kill the background process in teardown
how is it going?
please halt the timer when the game ends
停止ボタンが効かない
テストが終わったらサーバーを止めて
중지 버튼이 안 눌려요
le bouton stop ne marche pas
der Stopp-Knopf geht nicht
el botón de parar no funciona
кнопка стоп не работает
não pare, continue
the pause menu needs a resume option
停一下音乐的快捷键改成空格
给播放器加个停止功能
终止进程那段代码有 bug
这次先不做支付，别的照做
stopp nicht, mach weiter
把这句翻译成英文：全部停工
昨天部署的时候服务器全停了，日志在 /var/log/app.log，帮我查下原因，顺便看看为什么没有报警
We need a kitchen timer. It counts down from the time the user sets, rings when it reaches zero, and has buttons for start, pause and stop. Stop resets it to the time that was set.
等一下，先看看现在的尺寸
等脚本跑完再改下一处
睡五分钟再看一次结果
wait, look at the batch size first
sleep for five minutes, then check the review again
hold on to the old files until the import is done`,
	},
	resuming: {
		'resume': `
行了，接着弄吧
可以开工了
看完了，没问题，往下走
好了好了，继续搞
恢复吧
我看过了，你们接着干
复工
没事了，照旧
误会一场，继续
ok you can carry on now
back to work please
resume
all clear, keep going
alright, pick it up where you left off
false alarm, continue
unpause
再開してください
続けていいですよ
다시 시작해 주세요
계속하세요
c'est bon, reprenez
weiter geht's
ya pueden seguir
riprendete pure
podem continuar
продолжайте, всё нормально
استأنفوا العمل
काम जारी रखो
tiếp tục đi
lanjutkan lagi
开始工作，注意版本兼容
继续做，导出那条先放后面
把日志补上，然后接着干活
go ahead, and mind the version numbers
please continue, but leave the old API alone`,
		'other': `
我还在看
再等等
等我确认完再继续
先别继续
为什么停了
继续按钮在哪
刚才改了哪些文件
下午再接着做
等我说继续再继续
不用继续了
我改了一下 AGENTS.md
这个继续教育网站的首页改一下
好的
把登录先修好再继续别的
什么时候能继续
I'm still checking
not yet
let me finish reading first
the continue button is grey
why did it stop?
resume the video from the last position is what I want
wait until tomorrow, then go on
まだ確認中です
아직 확인 중이에요
pas encore
noch nicht
todavía no
ещё нет
what did you change so far?
thanks
跑一下测试
章节不要分得这么细
缺什么工具就自己装
这一段去掉
把没修完的问题都修了
run the tests
fix all open issues
use the other tool
the changes were reverted? add some logs`,
	},
	creating: {
		'create': `
建吧
那你建一个呗
可以，你来弄
好呀
嗯嗯建
要的
创建
没问题，帮我建
行，搞一个
sure, go ahead
yes please
do it
yep make one
ok create it
作ってください
네, 만들어 주세요
oui, vas-y
ja, bitte anlegen
sí, créalo
да, создавай
sim, pode criar
buat saja`,
		'no': `
不用，我自己来
先不要
别建
不需要 git
no thanks, I'll do it myself
not now
don't
いいえ、自分でやります
아니요
non merci
nein, lieber nicht
no, gracias
нет, не надо`,
		'other': `
什么是仓库？
创建之前先告诉我会提交哪些文件
我要做一个记账的小工具
会不会把我的密码也提交上去
建之前把 node_modules 忽略掉
帮我写个贪吃蛇
git 是什么
仓库会传到网上吗
what is a git repository?
which files will be committed?
will it be public?
I want a todo app
first add a .gitignore for the build folder, then create it
リポジトリって何ですか
git이 뭐예요?
c'est quoi un dépôt ?
¿se sube a internet?
а это бесплатно?`,
	},
};
/** [{ question: 题目的名字, message: 原话, answers: 算对的选项 }] */
export const CASES = Object.entries(TEXTS).flatMap(([question, groups]) => Object.entries(groups).flatMap(([answers, lines]) => lines.trim().split('\n').map((message) => ({ question, message, answers: answers.split(' or ') }))));
