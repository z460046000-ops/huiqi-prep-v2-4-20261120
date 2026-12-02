/* 项目与事项分开的本地对话；回答读取当前资料，业务执行只由明确按钮触发。 */
(() => {
  'use strict';
  const S = () => window.PolicyStore;
  const U = () => window.PolicyUI;
  const drafts = new Map();
  // 内容安全（模拟开关 textBlocked）：被拦截的消息不进 task.messages（store 也会剥掉额外字段），
  // 只记在本页，按发送时的位置插回对话；点“编辑重发”或刷新页面后消失。
  const blockedMessages = new Map();
  const experts = {
    profile: { ...window.PolicyPersonas.get('profile'), subject: '企业档案', icon: 'building', prompts: ['企业档案还缺什么？', '哪些资料已经提供？'], placeholder: '补充企业情况，或问问档案还缺什么……' },
    match: { ...window.PolicyPersonas.get('match'), subject: '政策匹配', icon: 'search', prompts: ['为什么是这个匹配度', '还差哪些条件', '截止时间和补贴金额'], placeholder: '问问匹配原因、政策条件或适用范围……' },
    interpret: { ...window.PolicyPersonas.get('interpret'), subject: '条件解读', icon: 'book', prompts: ['申报条件怎么看？', '需要准备哪些材料？'], placeholder: '问问政策条款、适用范围或材料要求……' },
    diagnosis: { ...window.PolicyPersonas.get('diagnosis'), subject: '差距诊断', icon: 'check', prompts: ['还差哪些材料？', '应该先补什么？'], placeholder: '问问当前缺口，或需要补充哪些证明……' },
    // 用户消息左侧的小标签和侧栏、顶部步骤叫法一致（设计稿 figma-1201/08 写“整理申报材料”）。
    assembly: { ...window.PolicyPersonas.get('assembly'), subject: '整理申报材料', icon: 'file', prompts: ['还缺哪些材料', '申报书要写什么', '帮我润色申报书'], placeholder: '问问缺什么材料，或者该怎么写……' },
    guidance: { ...window.PolicyPersonas.get('guidance'), subject: '办理指引', icon: 'route', prompts: ['材料准备好了，帮我检查', '去哪里提交', '截止到什么时候'], placeholder: '问问材料是否齐全、去哪里提交或截止时间……' },
    review: { ...window.PolicyPersonas.get('review'), subject: '人工确认', icon: 'book', prompts: ['这个版本还要核对什么？', '有哪些历史版本？'], placeholder: '问问当前版本、引用来源或待核对内容……' },
    general: { ...window.PolicyPersonas.get('general'), subject: '项目沟通', icon: 'book', prompts: ['当前项目进展如何？', '接下来先处理什么？'], placeholder: '问问项目进度、资料缺口或材料版本……' },
  };
  const validWork = value => Object.hasOwn(experts, value) ? value : 'general';
  const versionsFor = task => S().getState().versions.filter(version => version.taskId === task.id).sort((a, b) => b.number - a.number);
  const policyFor = task => window.PolicyData.policies.find(policy => policy.id === task.policyId);
  const incomplete = task => task.requirements.filter(item => item.status !== 'ready' && item.required !== false);
  const keyFor = (taskId, workId) => `${taskId}:${workId}`;
  const summary = task => `${Object.values(task.steps).filter(Boolean).length}/5 项工作已完成；资料准备 ${task.requirements.filter(item => item.status === 'ready').length}/${task.requirements.length} 项。`;
  const gapsText = task => {
    const missing = task.requirements.filter(item => item.status === 'missing');
    const unknown = task.requirements.filter(item => item.status === 'unknown');
    const unmet = task.requirements.filter(item => item.status === 'unmet');
    const parts = [];
    if (missing.length) parts.push(`待补资料：${missing.map(item => item.label).join('、')}。`);
    if (unknown.length) parts.push(`待核实：${unknown.map(item => item.label).join('、')}。`);
    if (unmet.length) parts.push(`当前不满足的条件：${unmet.map(item => item.label).join('、')}。`);
    return parts.join('\n') || '资料清单已具备，正文和有效性仍需人工核对。';
  };

  function scopeReply(workId, message) {
    const find = /找政策|有什么政策|有哪些政策|哪些政策|推荐.{0,6}政策|能申报什么|能报什么|适合.{0,6}政策|帮我找|换.{0,4}政策|别的政策|其他政策/.test(message);
    const write = /怎么写|帮我写|写一份|撰写|润色|改写|初稿|组稿|生成.{0,6}(材料|申报书|初稿)/.test(message);
    const submit = /去哪.{0,4}(提交|报|办)|在哪.{0,4}(提交|报|办)|怎么提交|如何提交|提交到|办理渠道|官方系统|打不开|邮箱|网址|回执|盖章/.test(message);
    let action = '', intro, duties, follow;
    if (['match', 'interpret'].includes(workId)) {
      action = write ? '写申报材料' : submit ? '办理提交' : '';
      if (!action && /政策|条件|符合|满足|材料|资料|时间|截止|期限|金额|补贴|多少钱|原文|链接|部门|匹配|为什么|原因|概率|通过率|获批|企业|地区|行业|规模|营收|范围/.test(message)) return '';
      intro = '我是政策匹配与诊断专员，专注于帮您：';
      duties = '1. 按企业情况找到能申报的政策；\n2. 讲清每项政策的申报条件、材料要求、截止时间和金额；\n3. 解释匹配度高低和匹配原因。';
      follow = action === '写申报材料' ? '选好政策后点“申报这项政策”，申报材料专员会帮您准备材料。' : action === '办理提交' ? '材料准备好后，在“办理提交”这一步告诉您去哪里提交。' : '可以告诉我企业名称，或问问某项政策的条件。';
    } else if (['assembly', 'diagnosis', 'review'].includes(workId)) {
      action = find ? '找政策' : submit && !/材料|资料|申报书/.test(message) ? '办理提交' : '';
      if (!action && /材料|资料|写|润色|模板|申报书|上传|生成|缺|预审|建议|版本|章节|附件|照片|视频|格式|内容|来源|依据|进度/.test(message)) return '';
      intro = '我是申报材料专员，专注于帮您准备申报材料：';
      duties = '1. 您给我写好的内容，我按政策要求逐项预审，给出修改建议；\n2. 您给我零散的资料，我帮您整理成申报材料初稿；\n3. 告诉您还缺哪些材料、每份材料要写什么。';
      follow = action === '找政策' ? '想找能申报的政策，请从左侧“匹配政策”开始。' : action === '办理提交' ? '材料确认后，在“办理提交”这一步告诉您去哪里提交。' : '可以问我还缺什么材料，或者申报书该怎么写。';
    } else if (workId === 'guidance') {
      action = find ? '找政策' : write ? '写申报材料' : '';
      if (!action && /材料|齐|提交|办理|渠道|系统|邮箱|网址|截止|时间|盖章|格式|回执|打不开|流程|步骤|咨询|电话|指南|已提交|获批/.test(message)) return '';
      intro = '我是政策申报指引专员，专注于帮您办理提交：';
      duties = '1. 核对材料是否齐全、有没有明显问题；\n2. 告诉您去哪个官方系统或邮箱提交、怎么提交；\n3. 提醒截止时间和提交前要检查的事项。';
      follow = action === '找政策' ? '想找能申报的政策，请从左侧“匹配政策”开始。' : action === '写申报材料' ? '需要补写材料，点核对结果里的“去补写”。' : '可以问我材料齐不齐，或者去哪里提交。';
    } else return '';
    return `${action ? `抱歉，我无法帮您${action}。` : '抱歉，这个问题我回答不了。'}${intro}\n${duties}\n${follow}`;
  }

  function answer(task, message = '', requestedWork = 'general', checkScope = true) {
    const workId = validWork(requestedWork);
    if (message && checkScope) {
      const reply = scopeReply(workId, message);
      const policyQuestion = hasPolicy(task) && ['guidance', 'assembly'].includes(workId) && (/截止|什么时候|期限|来得及|还剩|齐|缺|还差|哪些材料|要什么材料|检查|核对/.test(message) || workId === 'guidance' && /去哪|在哪|怎么提交|如何提交|渠道|网址|邮箱|系统|怎么办理/.test(message));
      if (reply && !(policyQuestion && reply.startsWith('抱歉，这个问题我回答不了。'))) return reply;
    }
    const policy = policyFor(task);
    if (hasPolicy(task) && policy && ['guidance', 'assembly'].includes(workId)) {
      const publicPolicy = window.PolicyPublicPolicies?.find(item => item.id === task.policyId) || policy;
      const application = policy.application || {}, submit = application.submit;
      const { statusOf, daysLeft, windowText, confOf } = window.PolicyMatch;
      const title = policy.title, sourceUrl = policy.sourceUrl || publicPolicy.sourceUrl || '';
      const materials = task.requirements.filter(item => item.kind === 'material');
      const required = materials.filter(item => item.required !== false);
      if (/截止|什么时候|期限|来得及|还剩/.test(message)) {
        if (publicPolicy.category === '常态办理') return `「${title}」按纳税期常态办理，没有统一的申报截止时间。`;
        const confidence = confOf(publicPolicy, 'applicationEnd');
        const left = statusOf(publicPolicy) === 'open' && confidence !== 'low' ? `，还剩 ${daysLeft(publicPolicy)} 天` : '';
        const note = policy.applicationTimeNote || publicPolicy.applicationTimeNote;
        return [`「${title}」申报截止：${submit?.deadline || windowText(publicPolicy)}${left}。`, note, ['mid', 'low'].includes(confidence) ? `截止时间以原文为准：${sourceUrl}` : ''].filter(Boolean).join('\n');
      }
      if (workId === 'guidance' && /去哪|在哪|怎么提交|如何提交|渠道|网址|邮箱|系统|怎么办理/.test(message)) {
        const lines = [];
        if (confOf(publicPolicy, 'submitUrl') === 'low') lines.push(`「${title}」的办理入口还没核实，请先看政策原文写明的渠道：${sourceUrl}`);
        else if (submit) {
          lines.push(submit.email ? `「${title}」通过邮件报送：${submit.email}。` : `「${title}」在${submit.name}办理：${submit.url}。`);
          lines.push(...(submit.steps || []).map((step, index) => `${index + 1}. ${step}`));
          if (submit.contact) lines.push(`咨询：${submit.contact}`);
        } else lines.push(`请按政策原文写明的渠道办理：${sourceUrl}`);
        return [...lines, '提交要您本人完成，平台不代为提交。'].join('\n');
      }
      if (/齐|缺|还差|哪些材料|要什么材料|检查|核对/.test(message)) {
        const ready = required.filter(item => item.status === 'ready'), missing = required.filter(item => item.status !== 'ready');
        const optional = materials.filter(item => item.required === false);
        const lines = [`必需材料 ${required.length} 项，已准备 ${ready.length} 项。${missing.length ? '' : '必需材料都齐了。'}`];
        if (ready.length) lines.push(`已准备：${ready.map(item => item.label).join('、')}`);
        if (missing.length) lines.push(`还缺：${missing.map(item => `${item.label}${item.evidence || item.note ? `（${item.evidence || item.note}）` : ''}`).join('、')}`);
        if (optional.length) lines.push(`选填：${optional.map(item => item.label).join('、')}`);
        return lines.join('\n');
      }
      if (workId === 'assembly' && /怎么写|写什么|写哪些/.test(message) && !/润色/.test(message)) {
        const template = !application.noTemplate && application.templates?.[0];
        return [template ? `按官方模板《${template.label}》逐项填写。` : '这项政策没有官方模板，按材料清单准备。', ...required.map(item => {
          const spec = application.checklist?.find(entry => item.sourceId === `${task.policyId}-${entry.id}` || item.label === entry.label);
          return `${item.label}：${spec?.note || item.note || item.evidence || ''}${spec?.expects?.length ? `；预审会检查是否写到：${spec.expects.join('、')}` : ''}`;
        })].join('\n');
      }
    }
    const versions = versionsFor(task);
    const latest = versions[0];
    const gaps = incomplete(task);
    // 政策解读与匹配合成一步：选中哪条，就按哪条回答。
    if (workId === 'interpret' || workId === 'match' && task.interpretPolicyId) {
      const picked = window.PolicyData.policies.find(item => item.id === (task.interpretPolicyId || (workId === 'interpret' && task.steps.match ? task.policyId : '')));
      if (!picked) return '先选一项政策，我就能按它回答。';
      const pub = window.PolicyPublicPolicies?.find(item => item.id === picked.id);
      const scored = pub && window.PolicyMatch.policyScore?.(task, pub);
      // 匹配度原因、还差什么：按诊断四块的口径回答（PRD 8.1.5），不估算获批概率。
      if (scored && /为什么.{0,6}匹配度|匹配度.{0,6}(为什么|怎么来|怎么算)|还差|差哪些|差什么|差距/.test(message)) {
        const rows = scored.rows.filter(row => row.key !== 'materials' && (row.kind === '量化条件' || row.status === 'tbc'));
        const pick = status => rows.filter(row => row.status === status);
        const met = pick('ready'), gap = pick('missing'), todo = pick('unknown'), tbc = pick('tbc');
        const line = (title, list, fmt) => list.length ? `${title}：${list.map(fmt).join('；')}` : '';
        const head = /还差|差哪些|差什么|差距/.test(message)
          ? (gap.length || todo.length ? `「${picked.title}」还差这些条件：` : `「${picked.title}」能判断的条件都已满足。`)
          : `「${picked.title}」匹配度是${scored.level}，满足 ${met.length}/${rows.length} 条。`;
        return [head,
          /还差|差哪些|差什么|差距/.test(message) ? '' : line('已满足', met, row => `${row.label}（${row.current}）`),
          line('未达到', gap, row => `${row.label}：要求 ${row.required}，现在 ${row.current}`),
          line('待补充', todo, row => `${row.label}${row.isRequired ? '（必备）' : ''}`),
          line('申报前请确认', tbc, row => row.label),
          gap.length || todo.length ? '补充或修改企业信息后，匹配度会重新计算。' : ''].filter(Boolean).join('\n');
      }
      // 截止时间和补贴金额可以一起问。
      if (pub && /金额|补贴|多少钱|资助|奖励/.test(message)) {
        const money = pub.subsidy ? `${pub.subsidy.prefix || ''}${pub.subsidy.value}${pub.subsidy.unit}元` : '原文没有写明金额，以原文为准';
        return [`${picked.title}`, `扶持金额：${money}`, /截止|时间|什么时候|期限/.test(message) ? `申报时间：${picked.deadline}` : ''].filter(Boolean).join('\n');
      }
      if (/匹配度|匹配得|通过率|成功率|概率|几率|能过|获批/.test(message)) return window.PolicyMatch.scoreText(task, window.PolicyPublicPolicies?.find(item => item.id === picked.id));
      if (/材料|资料|准备|证明/.test(message)) return `${picked.title}\n所需材料：${picked.materials.join('、')}\n材料要和企业实际情况逐项对应。`;
      if (/时间|截止|什么时候|期限|还来得及/.test(message)) return `${picked.title}\n申报时间：${picked.deadline}\n具体批次以原文为准。`;
      if (/符合|能不能|能否|满足|够格/.test(message)) return `${picked.title}\n申报条件：\n${picked.conditions.map((condition,index)=>`${index+1}. ${condition}`).join('\n')}\n我只能帮你对照已有信息，能否申报要看原文和证明材料。`;
      if (/原文|链接|哪里看|出处/.test(message)) return picked.sourceUrl ? `政策原文：${picked.sourceUrl}` : '这项政策暂无原文链接。';
      if (/部门|谁发|哪里办|受理/.test(message)) return `${picked.title}\n发布部门：${picked.agency}`;
      return `${picked.title}\n${picked.summary}\n申报条件：\n${picked.conditions.map((condition,index)=>`${index+1}. ${condition}`).join('\n')}\n所需材料：${picked.materials.join('、')}`;
    }
    if (workId === 'guidance') {
      if (/已提交|已经提交|通过了吗|获批/.test(message)) return '当前没有官方平台的提交回执或审批结果，不能据此判断已经提交或获批。可以先核对材料版本与办理渠道。';
      // PRD 8.1.9：未选政策时给通用办理提示，并引导先选政策。
      if (!hasPolicy(task)) return `还没选定要办理的政策。先选一项，我按这项政策给材料清单、办理渠道和截止时间。\n选好之前，可以先了解通用流程：\n1. 确认政策原文、申报批次与截止时间。\n2. 按清单整理正文及附件，核对签字、盖章和文件格式。\n3. 由企业负责人确认准备提交的版本。\n4. 按政策指定的官方渠道办理并保存回执。\n本平台不会代为提交政府申报。`;
      return `办理前先核对四件事：\n1. 确认政策原文、申报批次与截止时间。\n2. 按清单整理正文及附件，核对签字、盖章和文件格式。\n3. 由企业负责人确认准备提交的版本。\n4. 按政策指定的官方渠道办理并保存回执。\n${latest ? `本项目最新材料为 V${latest.number}，${latest.status==='confirmed'?'已由你确认':'仍待核对'}。` : '本项目尚未保存材料版本，可以先准备资料。'}本平台不会代为提交政府申报。`;
    }
    if (/成功|概率|几率|获批/.test(message)) return '本产品不估算获批概率。可以到“政策解读与匹配”看匹配度，并逐项核对条件差距。';
    if (/已经(?:查|匹配|保存|补)|帮我(?:查|匹配|保存|补|生成|组稿)|开始(?:查|匹配|组稿)|直接(?:查|保存|生成)/.test(message)) {
      return '可以，点下方的按钮继续。' + '';
    }
    if (/版本|历史|保存/.test(message)) {
      return latest ? `本项目已保存 ${versions.length} 个材料版本，最新为 V${latest.number}（${latest.status === 'confirmed' ? '已确认' : '待核对'}）。每个版本保留当时的正文和引用资料，修改后需要另存新版本。` : '本项目还没有材料版本。传好材料后可以生成 Word。';
    }
    if (/来源|依据|正文|引用/.test(message) && ['assembly', 'review'].includes(workId)) {
      const available = task.sources.filter(source => source.provided && source.text.trim());
      return `当前可用来源 ${available.length} 份：${available.map(source => source.name).join('、') || '尚未提供'}。组稿只组织这些资料，缺失事实保留待补；保存的版本会同时保留引用快照。`;
    }
    if (/进度|进展|处理什么|接下来/.test(message)) return `${summary(task)}\n${gapsText(task)}\n可以先处理需要你补充或核对的事项；已有资料支持的工作可以继续准备。`;
    if (workId === 'profile') {
      const fields = [['name', '企业名称'], ['region', '地区'], ['industry', '行业']].filter(([field]) => !String(task.company[field] || '').trim()).map(([, label]) => label);
      const available = task.sources.filter(source => source.provided && source.text.trim());
      if (/已经|哪些资料|已提供/.test(message)) return available.length ? `本项目目前有 ${available.length} 份资料：${available.map(source => source.name).join('、')}。可以打开资料正文核对，不能仅凭文件名称认定条件满足。` : '本项目尚未录入资料。请先核对企业名称、注册地区、行业，再补充对应的企业资料。';
      return fields.length ? `企业档案还缺：${fields.join('、')}。先补充这些基本信息，已有资料也可以同时整理。` : `${task.company.name}，${task.company.region}，${task.company.industry}。${task.steps.profile ? '企业档案已确认。' : '基本信息已录入，尚待你确认。'}当前可用资料 ${available.length} 份，修改企业事实后需要重新核对政策匹配。`;
    }
    if (workId === 'match') {
      if (!task.steps.match) return '点一条政策，我按它给你解读。';
      if (/条件|范围|要求/.test(message)) return `${policy.title}\n${policy.conditions.join('\n')}\n以上条件来自当前政策模板，实际申报仍需核对正式文件。`;
      return `${policy.title}\n当前匹配依据：\n${policy.matchedReasons.join('\n')}\n这是候选项目，仍需结合具体条件和企业证明资料核对。`;
    }
    if (workId === 'diagnosis') {
      if (!task.steps.match) return '我负责对照政策，查出还缺什么材料。现在还没选政策，也可以先问我一般要准备什么。';
      if (!task.steps.diagnosis) return `已选政策：${policy.title}。点“开始核对”就能看到缺什么。`;
      if (!message) return '缺少证明材料只表示还不能判断，不等于企业不符合条件。缺的可以直接在这里补。';
      return `${gapsText(task)}\n缺少证明材料表示尚不能判断，不等于企业不符合条件。补充后可以继续核对。`;
    }
    if (workId === 'assembly') {
      if (!task.steps.match) return '先选一项要申报的政策，我就能按它列出要准备的材料。';
      if (!policy.template) return '当前项目没有申报模板，可先整理材料清单与填写指引。模板明确后再按章节组稿。';
      if (/润色|怎么写/.test(message)) return '上传或生成材料后，点“AI 建议”右边的“查看”，我会逐条列出原文、问题和修改建议。';
      return gaps.length ? `${gapsText(task)}
缺的内容传上来后，我帮你解析和润色。` : '政策要求的材料都齐了，可以生成 Word，下载修改后再传回来。';
    }
    if (workId === 'review') {
      if (!latest) return '当前还没有材料版本。传好材料后可以生成 Word。';
      const pending = latest.sections.filter(section => S().hasPendingMark(section.body));
      if (latest.status === 'confirmed') return `V${latest.number} 已由你确认。可以查看正文和引用快照；后续修改请保存新版本。材料确认不代表已向政府提交或获批。`;
      return `待核对版本：V${latest.number}。${gaps.length ? `还有 ${gaps.length} 项资料或条件待处理。` : '准备清单已具备。'}${pending.length ? `其中 ${pending.length} 个章节保留待补或待核对标记。` : ''}\n请核对企业事实、财务口径与引用来源，最终确认由你完成。`;
    }
    if (!task.steps.profile) return '先核对企业档案，确认地区、行业和可用资料。政策资料可以同时了解，针对企业的判断需要这些基本信息。';
    if (!task.steps.match) return '企业档案已确认，可以查找候选政策，也可以继续补充企业资料。';
    if (!task.steps.diagnosis) return '候选政策已确定，可以核对申报条件和材料差距。';
    return `${summary(task)}\n${gapsText(task)}${gaps.length ? '\n可以先准备已有资料支持的章节，缺失部分继续补充。' : '\n可继续整理草稿，并由你核对材料版本。'}`;
  }

  const hasPolicy = task => Boolean(task.steps?.match && task.policyId && task.policyId !== 'no-policy');
  function actionFor(task, workId) {
    const latest = versionsFor(task)[0];
    if (workId === 'interpret') return { route: 'policy', id: task.policyId, label: '查看政策条件', detail: '对照适用对象、申报条件和材料要求。' };
    if (workId === 'guidance' && !hasPolicy(task)) return { route: 'task', work: 'match', label: '先选政策', detail: '还没选定要办理的政策，先到政策解读与匹配里选一项。' };
    if (workId === 'guidance') return latest && latest.status !== 'confirmed' ? { route: 'task', work: 'review', label: `先核对 V${latest.number}`, detail: '提交前先逐段核对材料，确认后再看办理清单。' } : { route: 'guidance', label: '查看办理清单', detail: '核对提交前准备、材料版本及官方办理渠道。' };
    if (workId === 'profile') return { route: 'profile', label: '核对企业档案', detail: '确认企业信息，查看并补充资料来源。' };
    if (workId === 'match') {
      if (!task.steps.profile) return { route: 'profile', label: '先核对企业档案', detail: '企业地区与行业确认后，可以筛选候选政策。' };
      return task.steps.match ? { route: 'policy', label: '查看候选政策', detail: '查看匹配原因、适用条件和材料要求。' } : { action: 'run-match', label: '查找候选政策', detail: '根据当前企业档案筛选政策。' };
    }
    if (workId === 'diagnosis') {
      if (!task.steps.match) return { route: 'policy', label: '先选择候选政策', detail: '明确申报要求后，再核对企业差距。' };
      return task.steps.diagnosis ? { route: 'diagnosis', label: '查看并补充缺口', detail: '逐项补充资料，核对待确认的条件。' } : { action: 'run-diagnosis', label: '核对申报差距', detail: '对照政策要求，核对已有资料和缺口。' };
    }
    if (workId === 'review') return latest ? { route: 'version', id: latest.id, label: `核对 V${latest.number}`, detail: '查看正文与来源，由你确认材料版本。' } : { route: 'assembly', label: '先保存材料草稿', detail: '保存首版后，才能核对正文与来源快照。' };
    if (workId === 'assembly') return { route: 'task', work: 'assembly', label: '继续准备材料', detail: '传好材料后可以生成 Word。' };
    const next = !task.steps.profile ? 'profile' : !task.steps.match ? 'match' : !task.steps.diagnosis ? 'diagnosis' : !task.steps.assembly ? 'assembly' : 'review';
    return actionFor(task, next);
  }

  /* 材料卡：申报材料和办理指引的核对卡共用。上传完整文件，或批量传零散资料由 AI 生成；有文件后可重新上传、删除。 */
  function uploadRow({ inputAttrs, title, hint, generate = '' }) {
    const E = U().escape, I = U().icon;
    return `<div class="upload-row"><label class="upload-main"><span class="upload-icon" aria-hidden="true">${I('upload')}</span><span class="upload-text"><b>${E(title)}</b><small>${E(hint)}</small></span><input type="file" ${inputAttrs}></label>${generate ? `<span class="upload-alt"><span>只有零散资料？</span>${generate}</span>` : ''}</div>`;
  }
  // override：办理指引的核对卡把核对结论写进这一块（text），并在标题行加“去补写”（action），不再另起一段“有问题”。
  function adviceMarkup(task,source,attrs,override=null){
    const E=U().escape,I=U().icon;
    const text=override?.text||window.PolicyMatch?.materialAdvice(task,source)||'';
    return `<div class="prep-advice${override?.warn?' is-warn':''}"><div class="prep-advice-head"><span class="prep-advice-mark" aria-hidden="true">${I('spark')}</span><b>AI 建议</b>${override?.action||''}<button type="button" class="text-button prep-advice-view" data-action="material-review" ${attrs}>查看 ${I('chevron')}</button></div><p>${E(text)}</p></div>`;
  }
  function materialCard(task,item,compact=false,label='',advice=null){
    const E=U().escape,I=U().icon;
    // 照片、视频（库表 media: true）只能上传，不提供 AI 生成。
    const policy=(window.PolicyPublicPolicies||[]).find(entry=>(item.sourceId||'').startsWith(`${entry.id}-`));
    const spec=policy?.application?.checklist.find(entry=>`${policy.id}-${entry.id}`===item.sourceId);
    // 证照、审计报告、盖章协议这类材料（uploadOnly）也只能上传。
    const media=Boolean(spec?.media), uploadOnly=media||Boolean(spec?.uploadOnly);
    const accept=media?'.jpg,.jpeg,.png,.mp4,.mov':'.doc,.docx,.txt,.md,.htm,.html,.pdf,.jpg,.jpeg,.png';
      const attrs=`data-task="${E(task.id)}" data-source="${E(item.sourceId||'')}"`;
      const source=task.sources.find(entry=>entry.id===item.sourceId);
      const count=window.PolicyMaterials?.generatingCount(task.id,item.sourceId)||0;
      const ready=item.status==='ready'&&source;
      const generated=ready&&source.type==='generated';
      const note=!ready?window.PolicyMatch?.applicationNote(task,item)||'':'';
      const state=count?['is-busy','生成中']:generated?['is-done','AI 已生成']:ready?['is-done','已上传']:item.required===false?['','选填']:['','待准备'];
      const head=`<header class="prep-card-head"><span class="prep-card-icon" aria-hidden="true">${I('file')}</span><h4><button type="button" class="prep-card-open" data-action="material-review" ${attrs}>${E(label)}${E(item.label)}</button></h4><span class="prep-state ${state[0]}">${state[0]==='is-done'?I('check'):''}${state[1]}</span></header>`;
      const generate=label=>`<label class="prep-alt-link"><span>${label}</span>${I('chevron')}<input type="file" multiple data-source-generate ${attrs} accept="${accept}" aria-label="批量选择零散资料，AI 生成${E(item.label)}"></label>`;
      let body='';
      if(count)body=`<div class="prep-busy" role="status"><span class="prep-spinner" aria-hidden="true"></span><div><strong>AI 正在生成《${E(item.label)}》</strong><small>正在从 ${count} 份资料里提取内容</small></div></div>`;
      // 内容安全（模拟开关）：被拦截的资料只显示文件名和“未通过审核”，没有 AI 建议，只有重新上传、删除。
      else if(source&&!source.provided&&window.PolicyMatch?.isSourceBlocked(task.id,source.id)){
        const fileName=source.fileName||'未命名文件';
        body=`<div class="prep-file is-blocked"><span class="prep-file-blocked-icon" aria-hidden="true">${I('ban')}</span><div class="prep-file-text"><div class="prep-blocked-name"><strong title="${E(fileName)}">${E(fileName)}</strong><span class="blocked-tag">未通过审核</span></div></div><div class="prep-file-actions"><button type="button" class="text-button prep-file-delete" data-action="material-delete" ${attrs}>删除</button><label class="chat-gap-upload">重新上传<input type="file" data-source-upload ${attrs} accept="${accept}" aria-label="重新上传${E(item.label)}"></label></div></div><p class="prep-blocked-note">内容未通过安全审核，未做解析，也不会用于申报材料。</p>`;
      }
      else if(ready){
        const fileName=source.fileName||`${item.label}.doc`;
        body=`<div class="prep-file"><span class="prep-file-icon" aria-hidden="true">${I('file')}</span><div class="prep-file-text"><strong title="${E(fileName)}">${E(fileName)}</strong></div><div class="prep-file-actions"><button type="button" class="text-button prep-file-delete" data-action="material-delete" ${attrs}>删除</button><label class="chat-gap-upload">重新上传<input type="file" data-source-upload ${attrs} accept="${accept}" aria-label="重新上传${E(item.label)}"></label></div></div>${adviceMarkup(task,source,attrs,advice)}`;
      }else body=uploadRow({ inputAttrs: `data-source-upload ${attrs} accept="${accept}" aria-label="上传${E(item.label)}"`, title: '上传文件', hint: media ? '图片、视频' : 'Word、PDF、图片', generate: uploadOnly ? '' : generate('AI 生成') });
      return `<article class="prep-card${ready?' is-ready':''}${compact&&!ready&&!count?' is-compact':''}" data-status="${E(item.status)}">${head}${note?`<p class="prep-card-note">${E(note)}</p>`:''}${body}</article>`;
  }
  /* 政策申报辅助：每份材料一张卡。两条路得到同一份文件：上传完整文件，或批量传零散资料由 AI 生成。 */
  /* 材料卡片外层（卡头 + 进度 + 必需/选填分组）：申报材料和办理指引的核对卡共用。after(item) 返回追加在该项卡片后的内容。 */
  function prepSections(task,{required=[],optional=[],after=null,advice=null}={}){
    const done=required.filter(item=>item.status==='ready').length;
    const percent=required.length?Math.round(done/required.length*100):0;
    const card=(item,compact,label)=>{const html=materialCard(task,item,compact,label,advice?advice(item):null);const extra=after?after(item)||'':'';return extra?`<div class="check-material">${html}${extra}</div>`:html;};
    return `<header class="prep-head"><div class="prep-head-text">${window.PolicyMatch?.applicationIntro(task)||''}</div><div class="prep-progress"><strong>已准备 ${done} / ${required.length} 项</strong><span class="prep-progress-track" role="progressbar" aria-valuenow="${done}" aria-valuemax="${required.length}" aria-label="已准备 ${done}/${required.length} 项"><i style="width:${percent}%"></i></span></div></header><div class="prep-grid">${required.map((item,index)=>card(item,false,`材料 ${index+1}：`)).join('')}</div>${optional.length?`<h4 class="prep-subhead">选填材料</h4><div class="prep-stack">${optional.map((item,index)=>card(item,true,`选填 ${index+1}：`)).join('')}</div>`:''}`;
  }
  function prepMarkup(task,lead='') {
    const E=U().escape,expert=experts.assembly;
    const materials=task.requirements.filter(item=>item.kind==='material'&&item.required!==false);
    const optional=task.requirements.filter(item=>item.kind==='material'&&item.required===false);
    return `<div class="chat-message-row is-assistant chat-prep-row"><span class="chat-message-avatar chat-message-expert-avatar" aria-hidden="true" style="--portrait-x:${expert.x}%;--portrait-y:${expert.y}%"></span><div class="chat-message-body"><span class="chat-message-name">${E(expert.name)}</span><div class="chat-message chat-assistant chat-confirmation-bubble prep-bubble" role="group" aria-label="申报材料进度">${lead}${prepSections(task,{required:materials,optional})}</div></div></div>`;
  }

  function confirmationMarkup(task, workId) {
    const E=U().escape,I=U().icon,expert=experts[workId],policy=policyFor(task),latest=versionsFor(task)[0];
    const model=S().getWorkConfirmation(task.id,workId);
    const pending=U().getPendingDraft?.(task.id);
    const reasons=[...(pending?[pending.reason]:[]),...model.reasons];
    const labels={ready:'已具备',missing:'待补资料',unmet:'条件不满足',unknown:'待核实'};
    const provided=task.sources.filter(source=>source.provided && source.text.trim());
    const counts=Object.fromEntries(Object.keys(labels).map(status=>[status,task.requirements.filter(item=>item.status===status).length]));
    const facts=[];let title='',description='',confirmLabel='',gapList='',skipConfirm=false,ready=false;let actions=[];let gaps=[];
    if(workId==='profile'){
      title='请核对企业资料';description='确认企业信息后，继续核对适用政策。';confirmLabel='确认企业资料，继续匹配';
      facts.push(['企业名称',task.company.name||'待填写'],['注册地区',task.company.region||'待填写'],['所属行业',task.company.industry||'待填写'],['已提供资料',`${provided.length} 份`]);
      actions.push({action:'intake-edit',label:reasons.length?'补充资料':'修改企业信息'});
      if(!task.steps.profile)actions.push({action:'load-demo',label:'载入示例企业资料'});
    }else if(workId==='match'&&policy?.public&&task.steps.match){
      const requiredMaterials=task.requirements.filter(item=>item.kind==='material'&&item.required!==false);
      const prepared=requiredMaterials.filter(item=>item.status==='ready').length;
      if(latest?.status==='confirmed'){
        title=`「${policy.title}」的材料 V${latest.number} 已确认`;description='接下来去办理提交。';
        actions.push({route:'task',work:'guidance',label:'去办理提交'});
      }else if(requiredMaterials.length&&prepared===requiredMaterials.length){
        // 必需材料都传好了，只差确认版本。
        title=`正在申报「${policy.title}」`;description=`${requiredMaterials.length} 项必需材料已备齐，查看并确认材料版本后就能去办理提交。`;
        actions.push({route:'task',work:'assembly',label:'去确认材料'});
      }else{
        title=`正在申报「${policy.title}」`;description=`已准备 ${prepared}/${requiredMaterials.length} 项必需材料，接着准备材料。`;
        actions.push({route:'task',work:'assembly',label:'去准备材料'});
      }
      skipConfirm=true;
    }else if(workId==='match'){
      title='确认本次申报项目';description='请核对政策方向和适用条件，确定本次要准备的项目。';confirmLabel='确认这个项目，继续诊断';
      facts.push(['拟申报政策',policy?.title||'尚未选择'],['政策地区',policy?.region||'待核对']);
      if(task.steps.match)gaps=Array.isArray(policy?.matchedReasons)?policy.matchedReasons:[];
      actions.push(task.steps.match?{route:'policy',id:task.policyId,label:'查看或调整政策'}:!task.steps.profile?{action:'match-chat',work:'match',label:'补充资料'}:{action:'run-match',label:'执行政策匹配'});
    }else if(workId==='diagnosis'){
      const left=incomplete(task).length;
      title=`已具备 ${counts.ready}/${task.requirements.length} 项`;
      description=left?`按这项政策，还差 ${left} 项必须补。可以现在补，也可以先去组稿，缺的内容会标成待补。`:'必须的资料都齐了，正文和有效性仍需人工核对。';
      confirmLabel=left?'先去组稿，缺的之后补':'继续组稿';
      
      if(!task.steps.match)actions.push({route:'task',work:'match',label:'去选政策'});
    }else{
      const sources=new Set((latest?.sections||[]).flatMap(section=>section.sourceIds));
      const pendingSections=(latest?.sections||[]).filter(section=>!section.body.trim()||S().hasPendingMark(section.body));
      // 必填材料和核对项都齐了就只说这一句；点查看时，没有版本或版本过期会自动生成新版本。
      ready=!model.confirmed&&Boolean(policy?.template)&&!policy?.noPolicy&&task.steps.profile&&task.steps.match&&task.steps.diagnosis&&!incomplete(task).length;
      if(latest&&!ready)facts.push(['材料版本',`V${latest.number}`],['正文章节',`${latest.sections.length} 章`],['引用资料',`${sources.size} 份`]);
      // 组稿确认和最终核对是同一次确认，确认后直接去办理。
      title=ready?'信息全部准备完成，请查看':!latest?'生成申报材料':model.confirmed?'材料已确认':'请确认这版材料';
      description=ready?'':!latest?'根据您的企业材料，产出 V1 版本。':model.confirmed?`V${latest.number} 已确认，接下来可以去办理。`:pendingSections.length?`有 ${pendingSections.length} 份材料还有待补充的内容，查看后可以修改，不影响继续。`:'确认后就可以下载 Word，到官方系统提交。';
      confirmLabel=latest?`确认 V${latest.number}，去办理`:'确认材料，去办理';
      if(ready){}
      else if(!latest)actions.push({action:'mat-produce',work:'assembly',label:'生成并下载 Word'});
      else if(model.confirmed)actions.push({route:'task',work:'guidance',label:'去办理'});
      else if(model.reasons.length)actions.push(...[!task.steps.match?{route:'task',work:'match',label:'去选政策'}:!task.steps.profile?{action:'match-chat',work:'match',label:'补充资料'}:!task.steps.diagnosis?{route:'task',work:'assembly',label:'继续上传资料'}:incomplete(task).length?{route:'task',work:'assembly',label:incomplete(task).some(item=>item.kind==='material')?'继续上传资料':'去核实'}:null].filter(Boolean));
    }
    if(pending)actions.unshift({route:pending.route,id:pending.params.id,label:pending.route==='assembly'?'保存当前草稿':pending.route==='source'?'保存当前资料':'保存企业修改'});
    const attrs=action=>`${action.route?`data-route="${action.route}"`:`data-action="${action.action}"`} data-task="${E(task.id)}" data-work="${E(action.work||workId)}"${action.id?` data-id="${E(action.id)}"`:''}`;
    const uniqueActions=actions.filter((action,index,list)=>list.findIndex(other=>other.route===action.route&&other.action===action.action&&other.id===action.id)===index);
    // 有必要条件没满足时不摆灰按钮，主按钮就是去补。
    const lead=skipConfirm||model.reasons.length&&latest?uniqueActions[0]:null;
    // 材料版本不在卡片上确认：点整张卡片打开抽屉，核对后在抽屉里确认。
    const reviewable=['assembly','review'].includes(workId)&&(latest||ready);
    // 齐备时版本过期不算问题，只留未保存草稿的提示。
    const shownReasons=ready?reasons.slice(0,pending?1:0):reasons;
    const showBlockers=shownReasons.length&&!(workId==='diagnosis'&&!task.steps.diagnosis)&&(latest||!['assembly','review'].includes(workId));
    return `<div class="chat-message-row is-assistant chat-confirmation-row" data-confirmation-work="${workId}"><span class="chat-message-avatar chat-message-expert-avatar" aria-hidden="true" style="--portrait-x:${expert.x}%;--portrait-y:${expert.y}%"></span><div class="chat-message-body"><span class="chat-message-name">${E(expert.name)}</span><div class="chat-message chat-assistant chat-confirmation-bubble${reviewable?' is-clickable':''}" role="group" aria-label="${E(title)}"><h3>${E(title)}</h3>${description?`<p class="chat-confirmation-summary">${E(description)}</p>`:''}${facts.length?`<dl class="chat-confirmation-facts">${facts.map(([label,value])=>`<div><dt>${E(label)}</dt><dd>${E(value)}</dd></div>`).join('')}</dl>`:''}${gapList}${gaps.length?`<ul class="chat-confirmation-details">${gaps.map(text=>`<li>${E(text)}</li>`).join('')}</ul>`:''}${showBlockers?`<ul class="chat-confirmation-blockers" aria-label="需要先处理的事项">${[...new Set(shownReasons)].map(reason=>`<li>${E(reason)}</li>`).join('')}</ul>`:''}<div class="chat-confirmation-actions">${uniqueActions.map(action=>`<button type="button" class="${action===lead?'button button-primary':'text-button'}" ${attrs(action)}>${E(action.label)} ${I('arrow')}</button>`).join('')}${reviewable?`<button type="button" class="${uniqueActions.length?'text-button':'button button-primary'} chat-card-open" data-action="mat-open-latest" data-task="${E(task.id)}" data-work="${E(workId)}"${latest?` data-version-id="${E(latest.id)}"`:''}>查看 ${I('arrow')}</button>`:''}${!reviewable&&!skipConfirm&&!model.confirmed&&!model.reasons.length?`<button type="button" class="button button-primary" data-action="confirm-work" data-task="${E(task.id)}" data-work="${workId}" data-confirmation-key="${model.fingerprint}"${['assembly','review'].includes(workId)&&model.versionId?` data-version-id="${E(model.versionId)}"`:''}${pending?' aria-disabled="true"':''}>${E(confirmLabel)}</button>`:''}</div></div></div></div>`;
  }

  function consultationMarkup(task, workId, action) {
    const E=U().escape,expert=experts[workId];
    const attrs=`${action.route?`data-route="${action.route}"`:`data-action="${action.action}"`} data-task="${E(task.id)}" data-work="${E(action.work||workId)}"${action.id?` data-id="${E(action.id)}"`:''}`;
    return `<div class="chat-message-row is-assistant"><span class="chat-message-avatar chat-message-expert-avatar" aria-hidden="true" style="--portrait-x:${expert.x}%;--portrait-y:${expert.y}%"></span><div class="chat-message-body"><span class="chat-message-name">${E(expert.name)}</span><div class="chat-message chat-assistant chat-confirmation-bubble"><p${action.multiline?' style="white-space:pre-line"':''}>${E(action.detail)}</p><div class="chat-confirmation-actions"><button type="button" class="text-button" ${attrs}>${E(action.label)} ${U().icon('arrow')}</button></div></div></div></div>`;
  }

  function render(taskId, requestedWork = 'general', options = {}) {
    const task = S().getTask(taskId);
    if (!task) return '';
    const E = U().escape, I = U().icon;
    const workId = validWork(requestedWork);
    const expert = experts[workId];
    const action = actionFor(task, workId);
    const messages = (task.messages || []).filter(message => validWork(message.workId) === workId);
    const history = workId === 'general' ? [] : (task.messages || []).filter(message => validWork(message.workId) === 'general');
    const messageHtml = (message, context = false) => {
      const isUser = message.role === 'user';
      const author = experts[validWork(message.workId)];
      const avatar = isUser
        ? '<span class="chat-message-avatar chat-message-user-avatar" aria-hidden="true">企</span>'
        : `<span class="chat-message-avatar chat-message-expert-avatar" aria-hidden="true" style="--portrait-x:${author.x}%;--portrait-y:${author.y}%"></span>`;
      // 12-02 设计稿：用户消息左边带一个蓝色小标签，写当前对话在做什么（样式见 figma.css“对话页”一节）。
      const body = isUser
        ? `<p class="chat-message chat-user"><span class="chat-user-chip"><img src="assets/figma/shell/chip-match.svg" alt="" width="16" height="16"><span>${E(author.subject)}</span></span><span class="chat-user-text">${E(message.text)}</span></p>`
        : `<p class="chat-message chat-${message.role}${context ? ' chat-context' : ''}">${E(message.text)}</p>`;
      const switchActions = message.kind === 'switch' && !message.resolved
        ? `<div class="chat-switch-actions"><button type="button" class="button button-primary" data-action="chat-switch-yes" data-task="${E(task.id)}" data-msg="${E(message.id)}">是，看「${E(message.company)}」</button><button type="button" class="button button-secondary" data-action="chat-switch-no" data-task="${E(task.id)}" data-msg="${E(message.id)}">不是，继续问「${E(task.company.name)}」</button></div>` : '';
      return `<div class="chat-message-row ${isUser ? 'is-user' : 'is-assistant'}">${avatar}<div class="chat-message-body"><span class="chat-message-name">${isUser ? '企业负责人' : E(author.name)}</span>${body}${isUser ? '' : switchActions}</div></div>`;
    };
    // 被拦截的消息按发送位置插回对话：气泡换成拦截样式，下方给“编辑重发”。
    const blockedThread = [...messages];
    (blockedMessages.get(keyFor(task.id, workId)) || []).slice().sort((a, b) => a.atIndex - b.atIndex).forEach(entry => blockedThread.splice(Math.min(entry.atIndex, blockedThread.length), 0, entry));
    const blockedHtml = entry => `<div class="chat-message-row is-user"><span class="chat-message-avatar chat-message-user-avatar" aria-hidden="true">企</span><div class="chat-message-body"><span class="chat-message-name">企业负责人</span><p class="chat-message chat-user is-blocked">${E(entry.text)}</p><p class="chat-blocked-note"><span class="chat-blocked-mark" aria-hidden="true">${I('warn-circle')}</span>这条消息含有不合规内容，未发送。请修改后重新发送。<button type="button" class="chat-blocked-edit" data-action="chat-blocked-edit" data-task="${E(task.id)}" data-work="${workId}" data-blocked-id="${E(entry.id)}">编辑重发</button></p></div></div>`;
    const statusLabel = options?.statusLabel ? `<span class="chat-expert-status">${E(options.statusLabel)}</span>` : '';
    // 申报辅助还没选政策：先选，选好才知道要备哪些材料。
    const choosingPolicy=workId==='assembly'&&!task.steps.match&&!versionsFor(task).length;
    const noTemplate=workId==='assembly'?window.PolicyMatch?.noTemplateNotice(task)||'':'';
    // V2.3：入口 2 先核对这条政策要看的条件；入口 3 先核对材料，再给办事指南。
    const policyCheck=workId==='assembly'?window.PolicyMatch?.policyCheckMarkup(task)||'':'';
    const guidanceCheck=workId==='guidance'?window.PolicyMatch?.guidanceCheckMarkup(task)||'':'';
    const policyNote=(['assembly','guidance'].includes(workId)?window.PolicyMatch?.expiredNotice(task)||'':'')+(workId==='assembly'&&!policyCheck&&task.entry!=='assembly'?window.PolicyMatch?.policyCheckNote(task)||'':'');
    // V2.3：入口 2、3 先还原选政策、填企业名这段对话；入口 2 确认后的匹配度并进材料卡片。
    const transcript=window.PolicyMatch?.pickTranscript(task,workId)||'';
    const lead=workId==='assembly'&&task.entry==='assembly'&&!policyCheck?window.PolicyMatch?.policyCheckLead(task)||'':'';
    // 入口 3：核对卡之后，“看办事指南”“去补写”按点击先后各出一问一答。
    const guideFlow=guidanceCheck?(window.PolicyMatch?.guideSteps(task.id)||[]).map(step=>step==='guide'?window.PolicyMatch.userBubble('看办事指南','guidance')+(window.PolicyMatch.guidanceMarkup(task)||''):window.PolicyMatch.userBubble('去补写','guidance')+prepMarkup(task)).join(''):'';
    const interpreting=policyCheck||(guidanceCheck?guidanceCheck+guideFlow:'')||noTemplate||(choosingPolicy?window.PolicyMatch?.assemblyPicker(task)||'':workId==='interpret'?window.PolicyMatch?.interpretMarkup(task)||'':workId==='guidance'?window.PolicyMatch?.guidanceMarkup(task)||'':'');
    const intake=interpreting||(workId==='profile'?window.PolicyMatch?.intakeMarkup(task)||'':workId==='match'?window.PolicyMatch?.matchChatMarkup(task)||'':'');
    const collecting=workId==='profile'&&window.PolicyMatch?.intakeActive(task)||workId==='match'&&window.PolicyMatch?.matchPending(task)||workId==='interpret'&&window.PolicyMatch?.interpretPicking(task);
    const attach=window.PolicyMatch?.composerAttach(task,workId==='profile'||workId==='match'&&window.PolicyMatch.intakeActive(task))||'';
    // 12-02 设计稿（figma-1201/02）：问 4 项时，输入框卡上部放问题面板，发送即开始匹配（match.js handleAskSubmit）；这时输入框不必填。
    const asking=Boolean(window.PolicyMatch?.asking?.(task));
    const ask=asking?window.PolicyMatch.askPanel(task):'';
    const needsPolicy=['diagnosis','assembly','review'].includes(workId)&&!task.steps.match&&!(workId==='assembly'&&policyFor(task)?.noPolicy);
    // V2.3：办理提交里点了“待整理 / 去补写”，材料收集卡片就在这个会话里弹出，不切到申报材料。
    const prep=workId==='assembly'&&task.steps.match&&task.steps.diagnosis&&!noTemplate&&!policyCheck?prepMarkup(task,lead):workId==='guidance'&&!guidanceCheck&&task.steps.match&&window.PolicyMatch?.prepOpen(task.id)?prepMarkup(task):'';
    const prepOnly=prep&&incomplete(task).length>0;
    // 12-02 设计稿（figma-1201/08、08b、09）：整理申报材料时材料块放进输入框卡上部（match.js uploadPanel），
    // 对话里只留一句引导和状态行（uploadTurn）；“必传文件传齐才能进行下一步”仍按上面的 prep / prepOnly 判断，没有材料项时退回原来的气泡。
    const upload=prep&&workId==='assembly'?window.PolicyMatch?.uploadTurn?.(task,lead)||'':'';
    const uploadBox=upload?window.PolicyMatch.uploadPanel(task,workId):'';
    // 办理指引还没选政策：通用流程和“先选政策”放在同一张卡片里。
    const noPolicyGuide=workId==='guidance'&&!hasPolicy(task)&&!interpreting;
    const currentTaskBubble=collecting||interpreting||prepOnly?'':noPolicyGuide?consultationMarkup(task,workId,{...action,detail:answer(task,'',workId),multiline:true}):needsPolicy?consultationMarkup(task,workId,{route:'task',work:'match',label:'去选政策',detail:'选定要申报的政策后，我就能开始。没选之前可以先问我。'}):['profile','match','diagnosis','assembly','review'].includes(workId)?confirmationMarkup(task,workId):consultationMarkup(task,workId,action);
    return `<section class="adviser-card${collecting?(workId==='interpret'?' is-picking':' has-intake'):''}" data-chat-task="${E(task.id)}" data-chat-work="${workId}" aria-label="${E(expert.name)}对话">
      <header><span class="role-avatar chat-expert-avatar" aria-hidden="true" style="--portrait-x:${expert.x}%;--portrait-y:${expert.y}%"></span><div class="chat-header-identity"><h2>${E(expert.name)}</h2><div class="chat-expert-meta"><span class="muted chat-expert-subject">${expert.doing ? `正在帮你${E(expert.doing)}` : E(expert.can)}</span>${statusLabel}</div></div></header>
      <div class="chat-scroll-region" tabindex="0" aria-label="对话记录"><div class="chat-messages" aria-live="polite">${transcript}${policyNote}${intake || (prep || noPolicyGuide ? '' : messageHtml({ role: 'assistant', text: answer(task, '', workId), workId }, true))}${window.PolicyMatch?.uploadsMarkup(task,workId)||''}${upload||prep}${prep&&!prepOnly&&workId==='assembly'&&currentTaskBubble?window.PolicyMatch.userBubble('材料传好了','assembly'):''}${currentTaskBubble}${blockedThread.map(entry => entry.role ? messageHtml(entry) : blockedHtml(entry)).join('')}</div>
        ${history.length ? `<details class="chat-project-history"><summary>项目历史对话 <span>${history.length} 条</span></summary><div class="chat-messages">${history.map(message => messageHtml(message)).join('')}</div></details>` : ''}
      </div>
      <div class="chat-composer"><div class="chat-suggestions">${expert.prompts.map(prompt => `<button data-action="chat-prompt" data-task="${E(task.id)}" data-work="${workId}" data-prompt="${E(prompt)}">${E(prompt.replace(/[？?]$/, ''))}</button>`).join('')}</div>
        <form id="adviser-chat-form" data-task="${E(task.id)}" data-work="${workId}"${ask||uploadBox?' data-panel':''}${uploadBox?' data-upload':''}>${attach}${ask}${uploadBox}<label class="sr-only" for="adviser-message">向${E(expert.name)}提问</label><textarea id="adviser-message" name="message" rows="1" maxlength="2000"${asking||uploadBox?'':' required'} placeholder="${E(asking?'可输入信息，AI自动匹配':uploadBox?'拖拽文件到此区域或点击 ＋ 上传，可多份文件一起上传AI会自动识别。':expert.placeholder)}">${E(drafts.get(keyFor(task.id, workId)) || '')}</textarea><button type="submit" class="icon-button chat-send" aria-label="${asking?'开始匹配':'发送问题'}"${asking?` data-action="intake-confirm" data-task="${E(task.id)}"`:''}>${I('arrow')}</button></form>
      </div>
    </section>`;
  }

  // 任务、未建任务的选政策对话和首页表单共用同一套定位规则。
  function chatView() {
    const page = document.querySelector('#page-content');
    const region = page?.querySelector('.chat-scroll-region');
    const home = page?.querySelector('.start-hero');
    const rows = region
      ? [...region.querySelector('.chat-messages').querySelectorAll('.chat-message-row, .chat-prep-row')]
      : [...(home?.querySelectorAll('[data-home-intake]') || [])];
    return { page, region, home, rows };
  }

  function captureView() {
    const { page, region, rows } = chatView();
    const panel = page?.querySelector('.adviser-card[data-chat-task]');
    const input = panel?.querySelector('#adviser-message');
    if (input) drafts.set(keyFor(panel.dataset.chatTask, validWork(panel.dataset.chatWork)), input.value.slice(0, 2000));
    // 上传资料面板自己会滚动：上传后重绘，记下它滚到哪里。
    return { documentKey: page?.dataset.chatDocumentKey, rowCount: rows.length, top: region ? region.scrollTop : window.scrollY, boxTop: page?.querySelector('[data-upload-panel]')?.scrollTop || 0 };
  }

  function restoreView({ previous, followLatest = false } = {}) {
    const { page, region, home, rows } = chatView();
    const panel = page?.querySelector('.adviser-card[data-chat-task]');
    const input = panel?.querySelector('#adviser-message');
    const key = panel && keyFor(panel.dataset.chatTask, validWork(panel.dataset.chatWork));
    if (input && drafts.has(key)) input.value = drafts.get(key);
    const box = page?.querySelector('[data-upload-panel]');
    if (box && previous?.boxTop) box.scrollTop = previous.boxTop;
    if (!region && !home) return false;
    const same = previous?.documentKey === page.dataset.chatDocumentKey;
    const scroller = region || window;
    // innerHTML 会重建滚动容器；先恢复原位置，原地更新到这里就结束。
    if (previous && same) scroller.scrollTo({ top: previous.top, behavior: 'instant' });
    if (!followLatest && same && rows.length <= previous.rowCount) return true;
    if (!rows.length) return true;
    const enteringAnotherConversation = !same;
    const workId = panel?.dataset.chatWork;
    const height = region ? region.clientHeight : window.innerHeight;
    const viewportTop = region ? region.getBoundingClientRect().top + region.clientTop : 0;
    const currentTop = region ? region.scrollTop : window.scrollY;
    const maxTop = region ? region.scrollHeight - height : document.documentElement.scrollHeight - height;
    let anchor = null;
    if (enteringAnotherConversation && workId === 'assembly') anchor = region.querySelector('.chat-prep-row');
    if (enteringAnotherConversation && workId === 'guidance') anchor = region.querySelector('.check-card')?.closest('.chat-message-row');
    if (anchor) {
      const bounds = anchor.getBoundingClientRect();
      const top = currentTop + bounds.top - viewportTop - 12;
      scroller.scrollTo({ top: Math.max(0, Math.min(top, maxTop)), behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      return true;
    }
    const first = rows[same ? previous.rowCount : rows.length - 1];
    const lastBounds = rows.at(-1).getBoundingClientRect();
    const firstBounds = first?.getBoundingClientRect();
    // 超高新增内容从第一行开始读；动画阶段只跟随底部。
    const top = !followLatest && firstBounds && lastBounds.bottom - firstBounds.top > height
      ? currentTop + firstBounds.top - viewportTop - 12
      : region ? maxTop : currentTop + lastBounds.bottom - height + 12;
    scroller.scrollTo({ top: Math.max(0, Math.min(top, maxTop)), behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    return true;
  }

  // 对话里提到另一家企业：先弹“切换企业”卡确认，不直接按当前企业回答（12-02 定）。
  const LEAD_WORDS = /^(?:请问|帮我|帮忙|麻烦|看看|看一下|查查|查一下|问问|问一下|我想问|想问|那|还有|换成|如果是|那么)+/;
  function otherCompany(task, text) {
    const m = text.match(/[\u4e00-\u9fa5A-Za-z0-9（）()]{2,40}?(?:股份有限公司|有限责任公司|有限公司|集团)/);
    const name = m ? m[0].replace(LEAD_WORDS, '') : '';
    return name.length >= 4 && name !== (task.company?.name || '').trim() ? name : '';
  }
  function send(taskId, message, requestedWork = 'general', checkScope = false) {
    const task = S().getTask(taskId);
    const workId = validWork(requestedWork);
    const value = typeof message === 'string' ? message.trim().slice(0, 2000) : '';
    if (!task || !value) return;
    const expertId = experts[workId].id;
    // 内容安全（模拟开关 textBlocked）：消息被拦截，只显示在对话里，不进上下文，也不生成回复（PRD 6.3 第 24 条）。
    const blocked = window.PolicySim?.on('textBlocked');
    const other = blocked ? '' : otherCompany(task, value);
    if (other) {
      const card = { role: 'assistant', kind: 'switch', id: `sw-${Date.now().toString(36)}`, company: other, ask: value, text: `您是要问「${other}」吗？`, workId, expertId };
      if (!S().updateTask(task.id, { selectedWorkId: workId, messages: [...(task.messages || []), { role: 'user', text: value, workId, expertId }, card] })) { U().toast('对话未能保存，请重试。'); return; }
      const box = document.querySelector('#adviser-message'); if (box) box.value = '';
      drafts.delete(keyFor(task.id, workId));
      U().refresh();
      return;
    }
    const saved = blocked || S().updateTask(task.id, { selectedWorkId: workId, messages: [...(task.messages || []), { role: 'user', text: value, workId, expertId }, { role: 'assistant', text: answer(task, value, workId, checkScope), workId, expertId }] });
    if (!saved) { U().toast('对话未能保存，请重试。'); return; }
    if (blocked) {
      const key = keyFor(task.id, workId);
      const list = blockedMessages.get(key) || [];
      list.push({ id: `blk-${Date.now().toString(36)}-${list.length}`, text: value, atIndex: (task.messages || []).filter(item => validWork(item.workId) === workId).length });
      blockedMessages.set(key, list);
    }
    const input = document.querySelector('#adviser-message');
    if (input?.closest('form')?.dataset.task === task.id && validWork(input.closest('form').dataset.work) === workId) input.value = '';
    drafts.delete(keyFor(task.id, workId));
    U().refresh();
    document.querySelector('#adviser-message')?.focus({ preventScroll: true });
  }
  document.addEventListener('input', event => {
    if (event.target.id !== 'adviser-message') return;
    // 默认一行，内容多时再长高。
    event.target.style.height = 'auto';
    event.target.style.height = `${Math.min(event.target.scrollHeight, 96)}px`;
    const form = event.target.closest('form');
    if (form?.dataset.task) drafts.set(keyFor(form.dataset.task, validWork(form.dataset.work)), event.target.value.slice(0, 2000));
  });
  // 回车发送，Shift+回车换行；输入法选词时的回车不算。
  document.addEventListener('keydown', event => {
    if (event.target.id !== 'adviser-message' || event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    event.target.form?.requestSubmit();
  });
  // 切换企业卡：是 = 给那家企业新开任务（当前企业的进度留在最近对话）；不是 = 继续按当前企业回答。
  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('[data-action="chat-switch-yes"], [data-action="chat-switch-no"]') : null;
    if (!target) return;
    const task = S().getTask(target.dataset.task);
    const card = task?.messages?.find(item => item.id === target.dataset.msg);
    if (!task || !card) return;
    const rest = task.messages.map(item => item === card ? { ...item, resolved: true } : item);
    if (target.dataset.action === 'chat-switch-no') {
      S().updateTask(task.id, { messages: [...rest, { role: 'assistant', text: answer(task, card.ask, card.workId, true), workId: card.workId, expertId: card.expertId }] });
      U().refresh();
      return;
    }
    const started = window.PolicyMatch?.startCompany?.(card.company);
    if (started === false) {
      S().updateTask(task.id, { messages: [...rest, { role: 'assistant', text: `没有查到「${card.company}」的工商信息，请核对企业全称是否和营业执照一致。`, workId: card.workId, expertId: card.expertId }] });
      U().refresh();
      return;
    }
    if (started) S().updateTask(task.id, { messages: rest });
  });
  // 编辑重发：原文回到输入框末尾，被拦截的消息从对话里移除。
  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('[data-action="chat-blocked-edit"]') : null;
    if (!target) return;
    const key = keyFor(target.dataset.task, validWork(target.dataset.work));
    const list = blockedMessages.get(key) || [];
    const entry = list.find(item => item.id === target.dataset.blockedId);
    if (!entry) return;
    blockedMessages.set(key, list.filter(item => item.id !== entry.id));
    const before = document.querySelector('#adviser-message');
    if (before) { before.value = entry.text; before.dispatchEvent(new Event('input', { bubbles: true })); }
    U().refresh();
    const input = document.querySelector('#adviser-message');
    if (input) { input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length); }
  });
  // 整理申报材料时，文件可以直接拖进输入框卡（设计稿 figma-1201/08）：拖入时卡片高亮，松手后走多文件自动对应（match.js bulkUpload）。
  // 面板打开期间，拖到页面别处也不让浏览器直接打开文件（那样会离开当前页面）。
  const uploadForm = target => target instanceof Element ? target.closest('#adviser-chat-form[data-upload]') : null;
  const draggingFiles = event => Boolean(event.dataTransfer) && Array.from(event.dataTransfer.types || []).includes('Files');
  document.addEventListener('dragover', event => {
    if (!draggingFiles(event) || !document.querySelector('#adviser-chat-form[data-upload]')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    uploadForm(event.target)?.classList.add('is-dragover');
  });
  document.addEventListener('dragleave', event => {
    const form = uploadForm(event.target);
    if (form && !(event.relatedTarget instanceof Node && form.contains(event.relatedTarget))) form.classList.remove('is-dragover');
  });
  document.addEventListener('drop', event => {
    if (!draggingFiles(event) || !document.querySelector('#adviser-chat-form[data-upload]')) return;
    document.querySelectorAll('#adviser-chat-form.is-dragover').forEach(node => node.classList.remove('is-dragover'));
    // 拖到某个上传按钮上：交给这个按钮自己处理（和点它选文件一样，是单个上传或 AI 生成）。
    if (event.target instanceof Element && event.target.closest('.fg-up-tile')) return;
    event.preventDefault();
    const form = uploadForm(event.target);
    const files = Array.from(event.dataTransfer.files || []);
    if (form && files.length) window.PolicyMatch?.bulkUpload?.(S().getTask(form.dataset.task), files);
  });
  window.PolicyChat = Object.freeze({ uploadRow, adviceMarkup, materialCard, prepSections, render, captureView, restoreView, answerFor: answer,
    // 当前对话在做什么（“政策匹配”“材料组稿”……），用户消息左侧的小标签用。
    subject: workId => experts[validWork(workId)].subject,
    forgetTask(taskId) {
      for (const map of [drafts, blockedMessages]) {
        for (const key of map.keys()) if(key.startsWith(`${taskId}:`)) map.delete(key);
      }
    },
    handleClick(target) {
      if (target.dataset.action !== 'chat-prompt') return false;
      send(target.dataset.task, target.dataset.prompt, target.dataset.work);
      return true;
    },
    handleSubmit(form, event) {
      if (form.id !== 'adviser-chat-form') return false;
      event.preventDefault();
      // 问题面板打开时（match.js asking），发送 = 按已选信息开始匹配，不当成一条对话消息。
      if (window.PolicyMatch?.handleAskSubmit?.(form)) return true;
      send(form.dataset.task, new FormData(form).get('message') || '', form.dataset.work, true);
      return true;
    },
  });
})();
