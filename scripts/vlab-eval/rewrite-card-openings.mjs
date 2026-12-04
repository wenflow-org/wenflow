#!/usr/bin/env node
/**
 * rewrite-card-openings.mjs — 把「解答机式」开场改成「认知提升式」开场（幂等）。
 *
 * 判据（2026-12-04 定位）：卡是提示词效果的观察样本，开场必须暴露「反复出现的判断困境」，
 * 而不是「这一次帮我搞定」。只改开场白/故事池首条 opening，不动目标、预算、追问。
 *
 * 用法：node scripts/vlab-eval/rewrite-card-openings.mjs --apply --db=D:/test/wenflow/.tmp-preview-db/dev.db
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.split('=').slice(1).join('=') : (process.argv.includes(`--${k}`) ? true : d);
};
const DB_FILE = path.resolve(ROOT, arg('db', 'D:/test/wenflow/.tmp-preview-db/dev.db'));
const APPLY = process.argv.includes('--apply');
const CARDS_FILE = path.join(ROOT, 'virtual-learners/cards/virtual-learners-200.json');
const RUN_DATE = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const BACKUP_FILE = path.join(ROOT, 'doc/local/runs', RUN_DATE, 'openings-rewrite-backup.json');

const REWRITES = {
  'golden-B14-c-pointer':
    '大一非科班学 C，指针这章我每次都是背语法：* 和 & 什么时候用、内存图怎么画，例题看着懂，一换题就卡住，只能抄室友改改变量名。我不想再靠背例题过关，想真正建立指针与内存的心智模型——以后拿到任何一段指针代码，自己能画出它在内存里到底指向哪。期末还有三个来月，每晚一小时。',
  'golden-B10-async-block':
    '我写了两三年 Flask，迁 FastAPI 时路由全标了 async，结果 10 并发压测 QPS 只有 4。后来才知道是路由里调了 requests 同步库，把事件循环挂住了。这类问题我遇到过三次，每次都是事后靠猜。我想真正搞懂事件循环到底怎么被阻塞、怎么一眼定位，以后换任何异步框架都能自己判断，而不是等出事再查。每周两个晚上。',
  'golden-B12-idempotent-token':
    '支付回调链路出过两次重复扣款，每次都是先加个防重 token 顶上；可先删 token 还是先执行业务、并发窗口怎么堵，我始终说不清。唯一索引能兜底，但和 token、setnx 各防哪种重复，我也只是背结论。我想把 HTTP 幂等语义和三种方案的边界真正厘清，以后设计资金接口能从原理上选型，而不是拼凑。',
  'golden-B13-tab-race':
    '设备管控页切 Tab 偶现数据错乱：A 请求 3 秒、B 请求 1 秒，B 先回来，3 秒后 A 又把 B 覆盖。防抖和置灰都被产品否了，测试环境还难复现。写过四年 Vue，这种竞态我第一次卡住。AbortController 和请求序号都听说过，但为什么能解、卸载时怎么统一清理，我没想透。我想搞懂「后发必须覆盖先发」的结构，以后能自己选对解法。',
  'golden-B09-docker-localhost':
    '把组里跑了三年的 Web 服务容器化，容器连宿主机 Postgres 一直 Connection refused；换内网 IP 能通，换环境又失效，host.docker.internal 在 Linux 还不存在。网络命名空间这套我每次都是试出来的。我想真正搞懂容器和宿主机到底怎么隔离、怎么互通，以后换平台也能一次写对，而不是背一个地址。',
  'golden-git-dag-06':
    '刚进团队实习，一个人写代码时只会 add / commit / push。现在几个人改同一个仓库，一让我 rebase、解冲突，或者不小心提交错分支，我就慌，生怕把同事代码搞丢。命令我背过，但每次都不知道它到底改了哪张图。我想建立 Git 的指针与提交图心智，以后遇到协作和误操作，能先判断再下手。',
  'golden-sql-perf-05':
    '初级后端，平时写 JOIN / GROUP BY 没问题，线上报表查询要 8 秒，DBA 让我看 EXPLAIN 调索引，那一堆 type、key、Extra 我完全不知道从哪下手，每次都是瞎加索引碰运气。我想搞懂优化器到底怎么选执行路径、索引为什么生效，以后看到慢查询能自己定位，而不是试到不慢为止。',
  'golden-py-clean-07':
    '学过一点 Python 基础，现在用 Pandas 做业务报表，可我一写就忍不住 for 循环一行行遍历，代码又慢又臭；多表合并、分组汇总经常报错或者行数莫名变多。我想建立向量化思维：看到任何一张表，能判断它该按列、按组还是按索引来表达，而不是把 Python 循环搬进 DataFrame。',
  'golden-D04-saas-nextday-churn':
    '协作 SaaS 增长负责人，新用户次留六周从 38% 跌到 24%。我们砍过低频功能、也访谈过用户，每次都能列一堆假设，但说不清哪个该先验、拿已有数据怎么验。老板要两周结论，我更想要一套能复用的归因框架：下次换产品、换指标，我也能自己把假设拆开、逐个证伪，而不是拍脑袋。',
  'golden-D06-lec-risk-calibration':
    '新入职制造企业做安全员，同一处登高作业，我评 L=3、D=126 要停用，干了二十年的班组长评 L=1、D=42，说「干一辈子没出过事」，拒绝签字。上月 43 项隐患报表全写已整改，我抽查一半只是买了器材没装。我不想再跟老师傅各说各话，想搞懂 L、E 取值到底拿什么校准、闭环验收该看什么证据。',
  'golden-D07-sprint-delay-attribution':
    '12 人团队 Scrum Master，连续三个迭代延期 30% 以上，每次复盘结论都是「估点不准，多留 buffer」，下个迭代照样延期。燃尽图里每期都有临时插入的线上 bug 和老板口头需求，占掉约四成工时，却从没进过计划。我想用过去三个迭代的工时流水把病因定量拆出来，让复盘不再开成猜谜会，也让自己以后能提前判断风险。',
  'golden-D14-key-account-upgrade':
    'B 端销售五年，不转行，但一直在「卖货」层面打转：客户是采购，关系靠酒桌，人家一提战略我就接不上。同事能跟客户总监聊行业趋势，一单顶我半年。CRM 里两百个客户，能聊战略的一个没有。我不想再靠喝酒和维护关系，想搞懂大客户分层、行业洞察、高层对话背后的判断结构，让自己换任何行业都能用。',
  'golden-C09-essay-argument':
    '高三，作文稳定 48 分（满分 60）却上不去：审题总偏一点，素材翻来覆去就那几个，结构也没新意。每次自己写着觉得挺顺，发下来就 42。我不想再靠背素材和套模板，想搞懂阅卷尺度背后到底在考什么论证能力——为什么这样立意更稳、这样展开更有层次，以后拿到任何题目都能自己判断。',
  'golden-eng-syntax-04':
    '词汇量六千，四六级都过了，可看《经济学人》或英文行业报告，遇到三四行一个句号的长难句就懵：每个单词都认识，连在一起不知道谁动作谁，得回读三四遍。我不想再逐句硬翻，想搞懂英文长句的骨架规律——先抓主干、再挂修饰，以后遇到任何长句都能一次拆清。',
};

const cardsDoc = JSON.parse(fs.readFileSync(CARDS_FILE, 'utf8'));
const cards = Array.isArray(cardsDoc) ? cardsDoc : cardsDoc.cards;

async function main() {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(DB_FILE, { readOnly: !APPLY });
  const rows = db.prepare('select id, learningGoal, profile from virtual_learner_profiles').all();
  const byTitle = new Map(rows.map((r) => [String(r.learningGoal || '').trim(), r]));
  const backup = [];
  const pending = [];

  for (const [cardKey, opening] of Object.entries(REWRITES)) {
    const card = cards.find((c) => c.cardKey === cardKey);
    if (!card) {
      console.log(`MISSING CARD ${cardKey}`);
      continue;
    }
    const title = String(card.story?.title || '').trim();
    const row = byTitle.get(title);
    if (!row) {
      console.log(`MISSING PROFILE ${cardKey} (${title})`);
      continue;
    }
    backup.push({ id: row.id, profile: row.profile });
    let profile = {};
    try {
      profile = JSON.parse(row.profile || '{}');
    } catch {
      profile = {};
    }
    const pool = Array.isArray(profile.storyPool) ? [...profile.storyPool] : [];
    if (pool[0]) pool[0] = { ...pool[0], visibleOpening: opening };
    const seed = {
      ...(profile.personaSeed || {}),
      scenarioCard: { ...(profile.personaSeed?.scenarioCard || {}), opening },
    };
    pending.push({ id: row.id, cardKey, profile: { ...profile, personaSeed: seed, storyPool: pool } });
  }

  if (!APPLY) {
    console.log(`dry-run: ${pending.length} 张开场白将改写`);
    for (const p of pending.slice(0, 3)) console.log(`  ${p.cardKey}: ${p.profile.storyPool?.[0]?.visibleOpening?.slice(0, 70)}…`);
    db.close?.();
    return;
  }

  fs.mkdirSync(path.dirname(BACKUP_FILE), { recursive: true });
  fs.writeFileSync(BACKUP_FILE, JSON.stringify({ db: DB_FILE, at: new Date().toISOString(), rows: backup }, null, 2));
  const update = db.prepare('update virtual_learner_profiles set profile=?, updatedAt=? where id=?');
  const now = new Date().toISOString();
  db.exec('begin');
  try {
    for (const p of pending) update.run(JSON.stringify(p.profile), now, p.id);
    db.exec('commit');
  } catch (error) {
    db.exec('rollback');
    throw error;
  }
  db.close?.();

  for (const card of cards) {
    if (!REWRITES[card.cardKey]) continue;
    card.story.visibleOpening = REWRITES[card.cardKey];
    if (card.persona) card.persona.background = card.persona.background; // 背景保留，开场单独控制
  }
  fs.writeFileSync(CARDS_FILE, JSON.stringify(cardsDoc, null, 2) + '\n');
  console.log(`applied ${pending.length} openings; backup ${BACKUP_FILE}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
