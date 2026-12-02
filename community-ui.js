/* global document, navigator */
'use strict';
window.CommunityUI = (() => {
  const modes={messages:['群发消息','group-broadcast',[['personal','个人账号'],['account-overview','账号总览'],['speakers','群内发言人'],['notices','私信任务'],['publication-history','个人执行历史'],['jobs','Bot 任务中心'],['history','Bot 执行历史'],['calendar','Bot 发送日历']]],
    invitations:['入群邀请','',[['links','邀请链接'],['requests','入群申请']]],
    joined:['已加入群组','',[['groups','群组目录'],['live','实时事件'],['stats','历史统计'],['contacts','订阅联系人'],['blacklist','黑名单']]],
    tasks:['任务中心','',[['jobs','全部任务'],['history','执行历史'],['calendar','发送日历'],['drafts','本地草稿']]]};
  const status={queued:'计划中',running:'发送中',paused:'已暂停',pausing:'暂停中',completed:'已完成',cancelled:'已取消',archived:'已删除',failed:'失败',unknown:'结果待核对',sent:'已发送',skipped:'已跳过',pending:'待审核',checking:'处理中',approved:'已批准',declined:'已拒绝'};
  const events={message:'消息活动',join:'成员加入',depart:'成员退出',membership:'机器人权限变更'};
  const types={group:'群组',supergroup:'超级群组',channel:'频道','group-broadcast':'群发消息',subscription:'私信任务',topic:'话题'};
  const day=86400000, localDate=ms=>new Date(new Date(ms).getTime()+28800000).toISOString().slice(0,10);
  const datetime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const date=t=>t&&Number.isFinite(new Date(t).getTime())?datetime.format(new Date(t)):'—';
  const esc = v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const btn = (label,action,id='',cls='')=>`<button type="button" class="btn ${cls}" data-community="${action}" data-key="${esc(id)}">${label}</button>`;
  const icon=name=>`<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="/lucide-sprite.svg#${name}"></use></svg>`;
  const opt = (v,t,selected='')=>`<option value="${esc(v)}" ${v===selected?'selected':''}>${esc(t)}</option>`;
  const pair = r => `${r.botId}:${r.id}`;
  const pill=(t,c='gray')=>`<span class="tag ${c}">${esc(t)}</span>`;
  const state=s=>pill(status[s]||s,({sent:'green',completed:'green',approved:'green',paused:'orange',unknown:'orange',pending:'orange',queued:'blue',running:'blue'})[s]);
  const title=(n,d)=>`<strong>${esc(n)}</strong>${d?`<small class="community-muted">${esc(d)}</small>`:''}`;
  const table=(headers,rows,empty)=>rows.length?`<div class="tablewrap community-table"><table class="table"><thead><tr>${headers.map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(c=>`<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:`<div class="empty">${empty}</div>`;
  const field=(label,html)=>`<label class="community-field"><span>${label}</span>${html}</label>`;
  const select=(name,options,more='')=>`<select class="field" name="${name}" ${more}>${options}</select>`;
  const subscribed=c=>c.type==='private'&&c.inbound&&c.subscribed&&c.subscriptionSource==='self'&&!c.blocked;
  const group=c=>['group','supergroup','channel'].includes(c.type);
  const present=c=>group(c)&&!['left','kicked'].includes(c.botStatus);
  const prompts={pause:'暂停所选任务？',resume:'恢复所选任务？',cancel:'取消所选任务的后续发送？',archive:'删除所选任务？执行记录仍会保留。'};
  let ctx, view, tab, botFilter='', historySource='', query='', typeFilter='', groupFilter='', sort='', selected=new Set(), month=localDate(Date.now()).slice(0,7);
  const bots=()=>ctx.liveBots, chats=()=>ctx.liveState.chats||[], info=()=>ctx.liveState.community||{}, names=()=>modes[view], botName=id=>{let b=bots().find(b=>b.id===id);return b?(b.username?`@${b.username}`:b.firstName):id;};
  const chatTitle=(bot,id)=>chats().find(c=>c.botId===bot&&c.id===id)?.title||id;
  const check=r=>(!botFilter||r.botId===botFilter);
  const match=(...vals)=>!query||vals.some(v=>String(v??'').toLowerCase().includes(query.toLowerCase()));
  const jobs=()=>ctx.liveJobs.filter(j=>check(j)&&(!names()[1]||j.type===names()[1])&&match(j.name,j.text,j.id));
  const jobName=j=>j.name||`${types[j.type]||'广播'} #${j.id}`;
  const rowTools=(...html)=>`<div class="actions">${html.join('')}</div>`;
  const groupRows=()=>chats().filter(c=>group(c)&&check(c)&&match(c.title,c.username,c.id)&&(!typeFilter||c.type===typeFilter)&&(!groupFilter||(groupFilter==='authorized'?c.authorized&&present(c):groupFilter==='joined'?present(c):!present(c)))).sort((a,b)=>sort==='members'?(b.members??-1)-(a.members??-1):sort==='recent'?(b.lastDate||0)-(a.lastDate||0):String(a.title).localeCompare(String(b.title),'zh-CN'));
  const jobPayload=(ids,mode)=>post('job-action',{ids,mode});
  async function post(action,data){return ctx.api(`/api/community/${action}`,{method:'POST',body:JSON.stringify(data)});}
  function toolbar(extra=''){
    return `<div class="filters community-filters"><select class="field" id="community-bot" aria-label="筛选机器人">${opt('','全部机器人',botFilter)}${bots().map(b=>opt(b.id,botName(b.id),botFilter)).join('')}</select><input class="field search" type="search" id="community-query" placeholder="搜索名称或内容" aria-label="搜索当前栏目" value="${esc(query)}">${extra}</div>`;
  }
  const bulkLabel = { dm: '批量私发', invite: '批量拉人' };
  const bulkStatuses = {
    running: ['进行中', 'blue'], completed: ['已完成', 'green'], partial: ['部分完成', 'orange'],
    failed: ['失败', 'danger'], cancelled: ['已停止', 'orange'], unknown: ['结果待核对', 'orange'], legacy: ['旧报表'],
  };
  const messagePreview = message => [message.text, message.attachment && '附件 ' + message.attachment].filter(Boolean).join(' · ');
  const bulkStatus = run => pill(...(bulkStatuses[run.state] || bulkStatuses.unknown));
  function bulkPurpose(run) {
    if (run.state === 'legacy') return `向用户发送私信，已有 ${run.success + run.failed} 条结果`;
    if (run.kind === 'invite') return `邀请 ${run.totalUsers} 名用户加入 ${run.totalGroups} 个群组`;
    return `向 ${run.totalUsers} 名用户私发消息，配置了 ${run.totalMessages} 条消息`;
  }
  function bulkCounts(run) {
    return `成功 ${run.success} · 失败 ${run.failed}` + (run.pending == null ? '' : ` · 未处理 ${run.pending}`);
  }
  function taskList(){
    const list=jobs().filter(j=>j.state!=='archived');
    const multi=selected.size?`<div class="community-bulk actions">已选 ${selected.size} 项${Object.entries({pause:'批量暂停',resume:'批量恢复',archive:'批量删除'}).map(([m,n])=>btn(n,'job-'+m,'','small')).join('')}</div>`:'';
    const rows=list.map(j=>[`<input type="checkbox" aria-label="选择 ${esc(jobName(j))}" data-job-selection="${esc(j.id)}" ${selected.has(j.id)?'checked':''}>`,btn(esc(jobName(j)),'job-detail',j.id,'small')+`<small class="community-muted">${esc(botName(j.botId))}</small>`,state(j.state),`${date(j.scheduleAt)}${j.repeat?' · 每日':''}`,`${j.completed} / ${j.total}`,rowTools(
      (!j.startedAt&&['queued','paused'].includes(j.state))?btn('编辑','job-form',j.id,'small'):'',j.state==='paused'?btn('恢复','job-resume',j.id,'small'):['queued','running'].includes(j.state)?btn('暂停','job-pause',j.id,'small'):'',
      ['running','pausing'].includes(j.state)?btn('取消','job-cancel',j.id,'small danger'):btn('删除','job-archive',j.id,'small danger'))]);
    return toolbar()+multi+table(['<input id="community-select-all" aria-label="选中前 100 项" type="checkbox" '+(list.length?'':'disabled')+' '+(list.length&&list.slice(0,100).every(j=>selected.has(j.id))?'checked':'')+'>','任务 / 机器人','状态','计划时间 (UTC+8)','进度','操作'],rows,view==='subscribers'?'暂无私信任务':'暂无任务');
  }
  function history(){
    if (view === 'tasks') {
      const rows = [];
      if (!historySource || historySource.startsWith('bot:')) {
        for (const j of ctx.liveJobs) {
          if (historySource && historySource !== 'bot:' + j.botId) continue;
          for (const r of [...(j.results || []), ...(j.history || [])]) {
            if (!match(jobName(j), j.text, j.id, botName(j.botId), r.title)) continue;
            const at = r.at || j.finishedAt || j.startedAt;
            rows.push({ at, cells: [date(at), title(jobName(j), botName(j.botId)), esc(r.title), state(r.state), esc(r.error || '—'), '—'] });
          }
        }
      }
      for (const run of ctx.liveState.bulkHistory || []) {
        if (historySource && historySource !== run.kind) continue;
        const label = bulkLabel[run.kind];
        if (!match(label, bulkPurpose(run), ...run.accounts, ...run.groups, ...run.messages.map(messagePreview))) continue;
        const at = run.finishedAt || run.startedAt;
        const preview = run.kind === 'invite' ? run.groups[0] : run.messages[0] && messagePreview(run.messages[0]);
        rows.push({ at, cells: [
          date(at), title(label, '个人账号'), esc(bulkPurpose(run)), bulkStatus(run),
          title(bulkCounts(run), preview || run.error), btn('查看详情', 'bulk-history-detail', run.id, 'small'),
        ] });
      }
      rows.sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
      const sources = [['', '全部来源'], ['dm', '批量私发'], ['invite', '批量拉人'], ...bots().map(bot => ['bot:' + bot.id, botName(bot.id)])];
      const filters = `<div class="filters community-filters"><select class="field" id="community-history-source" aria-label="筛选执行来源">${sources.map(([id, label]) => opt(id, label, historySource)).join('')}</select><input class="field search" type="search" id="community-query" placeholder="搜索任务、账号或内容" aria-label="搜索当前栏目" value="${esc(query)}"></div>`;
      return filters + table(['时间 (UTC+8)', '任务', '用途', '状态', '结果', '操作'], rows.slice(0, 500).map(row => row.cells), '暂无执行记录');
    }
    const rows=jobs().flatMap(j=>[...(j.results||[]),...(j.history||[])].map(r=>({j,r,at:r.at||j.finishedAt||j.startedAt}))).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
    return toolbar()+table(['时间 (UTC+8)','任务','目标','状态','说明'],rows.slice(0,500).map(({j,r,at})=>[date(at),title(jobName(j),botName(j.botId)),esc(r.title),state(r.state),esc(r.error||'—')]),'暂无执行记录');
  }
  function showBulkHistory(run) {
    const invite = run.kind === 'invite';
    const config = run.config;
    const items = [];
    if (config) {
      const delay = config.delayMode === 'fixed' || config.minDelaySec === config.maxDelaySec
        ? config.minDelaySec : `${config.minDelaySec}～${config.maxDelaySec}`;
      items.push(`单账号操作间隔 ${delay} 秒`);
      if (config.perAccountLimit > 0) items.push(`每个账号最多处理 ${config.perAccountLimit} 人`);
      if (invite) {
        items.push(`${run.accountCount} 个账号并发`);
        if (config.perGroupTotalLimit > 0) items.push(`每群最多邀请 ${config.perGroupTotalLimit} 人`);
      } else {
        const mode = { random: '随机选取', sequential: '按顺序选取', all: '发送全部消息' }[config.listSendMode];
        items.push(mode, `${Math.min(config.threads || 1, run.accountCount)} 个并发线程`);
        if (config.listSendMode !== 'all') items.push(`每人选取 ${config.receiveCount} 条消息`);
        if (config.delayMinutes > 0) items.push(`延时启动 ${config.delayMinutes} 分钟`);
        if (config.singleLineSend) items.push('逐行发送');
      }
    }
    const messages = run.messages.map(messagePreview);
    const label = bulkLabel[run.kind];
    const results = run.results.map(row => [
      esc(row.time?.includes('T') ? date(row.time) : row.time || '—'),
      title(row.user, row.resolvedUser && row.resolvedUser !== row.user ? row.resolvedUser : ''), esc(row.account || '—'),
      esc((invite ? row.group : row.content) || '—'),
      row.status === 'success' ? pill('成功', 'green') : pill('失败', 'danger'), esc(row.error || '—'),
    ]);
    const logs = run.logs.map(log => `[${log.time}] ${log.message}`).join('\n');
    const pending = run.pendingUsers || [];
    const section = (name, content) => `<section><h4>${name}</h4>${content}</section>`;
    ctx.showModal(`<div class="bulk-history-detail">
      <h3>${label} · 执行详情</h3>
      <p>${bulkStatus(run)} 开始 ${date(run.startedAt)}　结束 ${date(run.finishedAt)}</p>
      ${section('用途', `<p>${esc(bulkPurpose(run))}</p>`)}
      ${section('执行方式', `${run.accounts.length ? '<p>账号：' + esc(run.accounts.join('、')) + '</p>' : ''}
        ${items.length ? '<ul>' + items.map(item => `<li>${esc(item)}</li>`).join('') + '</ul>' : '<p>旧报表未保存执行设置。</p>'}
        ${run.groups.length ? '<p>目标群组：' + esc(run.groups.join('、')) + '</p>' : ''}
        ${messages.length ? '<pre class="community-message">' + esc(messages.join('\n')) + '</pre>' : ''}`)}
      ${section('执行结果', `<p>${esc(bulkCounts(run))}</p>${run.error ? '<p class="community-error">' + esc(run.error) + '</p>' : ''}
        ${run.success + run.failed > results.length ? `<p>显示最近 ${results.length} 条结果。</p>` : ''}
        ${table(['时间', '用户', '执行账号', invite ? '目标群组' : '消息内容', '结果', '失败原因'], results, '暂无逐条结果')}
        ${pending.length ? `<details><summary>查看未处理用户（${pending.length} / ${run.pending}）</summary><pre class="community-message">${esc(pending.join('\n'))}</pre></details>` : ''}`)}
      ${section('执行日志', logs ? `<pre class="community-message bulk-history-logs">${esc(logs)}</pre>` : '<p>暂无可用日志。</p>')}
      <div class="modal-actions"><button class="btn" type="button" data-close>关闭</button></div>
    </div>`);
  }
  function scheduled(d){return jobs().filter(j=>['queued','running','paused','pausing'].includes(j.state)&&j.scheduleAt&&(localDate(j.scheduleAt)===d||(j.repeat&&j.state==='queued'&&localDate(j.scheduleAt)<d)));}
  function calendar(){
    const [y,m]=month.split('-').map(Number),first=new Date(Date.UTC(y,m-1,1)), start=first.getTime()-((first.getUTCDay()+6)%7)*day, end=Date.UTC(y,m,1);
    const list=Array.from({length:Math.ceil((end-start)/(day*7))*7},(_,i)=>new Date(start+i*day).toISOString().slice(0,10));
    return toolbar(`<div class="actions community-month">${btn('‹','month','-1','small')}<b>${y} 年 ${m} 月</b>${btn('›','month','1','small')}</div>`)+`<div class="tablewrap"><div class="community-calendar">${'一二三四五六日'.split('').map(x=>`<strong>周${x}</strong>`).join('')}${list.map(d=>`<div class="${d.startsWith(month)?'':'outside'} ${d===localDate(Date.now())?'today':''}"><span>${Number(d.slice(-2))}</span>${scheduled(d).length?btn(`${scheduled(d).length} 项任务`,'calendar-day',d,'small'):''}</div>`).join('')}</div></div>`;
  }
  function contacts(blocked){
    const rows=chats().filter(c=>c.type==='private'&&c.inbound&&check(c)&&match(c.title,c.username,c.id)&&(blocked?c.blocked:!c.blocked&&(view!=='subscribers'||c.subscriptionSource==='self')));
    return toolbar(bots().length?btn('订阅链接','subscription-link'):'')+table(['联系人','机器人','状态','操作'],rows.map(c=>[title(c.title,c.username?`@${c.username}`:c.id),esc(botName(c.botId)),c.blocked?pill('已屏蔽','orange'):subscribed(c)?pill('已订阅','green'):pill('未订阅'),rowTools(subscribed(c)?btn('停用订阅','contact-disable',pair(c),'small'):'',btn(blocked?'解除屏蔽':'屏蔽',blocked?'contact-unblock':'contact-block',pair(c),'small'))]),blocked?'黑名单为空':'暂无联系人');
  }
  function groups(){
    const filters=`<select class="field" id="community-type" aria-label="群组类型">${opt('','所有类型',typeFilter)}${['group','supergroup','channel'].map(k=>opt(k,types[k],typeFilter)).join('')}</select><select class="field" id="community-group" aria-label="群组状态">${[['','所有状态'],['authorized','已授权'],['joined','已加入'],['left','已退出']].map(([v,t])=>opt(v,t,groupFilter)).join('')}</select><select class="field" id="community-sort" aria-label="群组排序">${[['','按名称'],['members','按成员数'],['recent','按最近活动']].map(([v,t])=>opt(v,t,sort)).join('')}</select>`;
    return toolbar(filters+btn('↓ 导出 TXT','export'))+table(['群组','类型','机器人','状态','成员','最近消息','操作'],groupRows().map(c=>[title(c.title,c.username?`@${c.username}`:c.id),esc(types[c.type]),esc(botName(c.botId)),!present(c)?pill('已退出'):c.authorized?pill('已授权','green'):pill('待授权','orange'),esc(c.members??'—'),date(c.lastDate?c.lastDate*1000:null),btn('详情','group-detail',pair(c),'small')]),'暂无同步群组');
  }
  function groupEvents(stats){
    const rows=(stats?info().history:info().events)||[];
    return toolbar()+table([stats?'日期 (UTC+8)':'时间 (UTC+8)','群组 / 机器人','事件',...(stats?['次数']:[])],rows.filter(r=>check(r)&&match(chatTitle(r.botId,r.chatId),events[r.kind])).map(r=>[stats?esc(r.day):date(r.time),title(chatTitle(r.botId,r.chatId),botName(r.botId)),esc(events[r.kind]||r.kind),...(stats?[esc(r.count)]:[])]),stats?'暂无历史统计':'暂无实时事件');
  }
  function links(requests){
    const items=info().invites||[];
    if(requests){
      const rows=(info().applicants||[]).map(a=>({a,i:items.find(i=>i.id===a.inviteId)})).filter(({a,i})=>i&&check(i)&&match(a.name,i.name,chatTitle(i.botId,i.chatId)));
      return toolbar()+table(['申请人','群组 / 邀请','时间','状态','操作'],rows.map(({a,i})=>[title(a.name||a.userId,a.userId),title(chatTitle(i.botId,i.chatId),i.name),date(a.at),state(a.state),a.state==='pending'?rowTools(btn('批准','review-approve',a.id,'small'),btn('拒绝','review-decline',a.id,'small danger')):'—']),'暂无入群申请');
    }
    return toolbar()+table(['邀请 / 群组','机器人','有效期至','状态','操作'],items.filter(i=>check(i)&&match(i.name,chatTitle(i.botId,i.chatId))).map(i=>[title(i.name,chatTitle(i.botId,i.chatId)),esc(botName(i.botId)),date(i.expires),i.revoked?pill('已撤销'):i.expires<=Date.now()?pill('已过期','orange'):pill('有效','green'),!i.revoked&&i.expires>Date.now()?rowTools(btn('复制链接','copy-invite',i.id,'small'),btn('撤销','revoke',i.id,'small danger')):'—']),'暂无邀请链接');
  }
  const faqGroups=()=>chats().filter(c=>present(c)&&c.type!=='channel'&&c.authorized&&c.posting&&check(c));
  function faq(){return toolbar()+table(['群组','机器人','状态','回复','操作'],faqGroups().filter(c=>match(c.title,c.faq)).map(c=>[title(c.title,c.id),esc(botName(c.botId)),pill(c.faq?'已启用':'未启用',c.faq?'green':'gray'),esc(c.faq||'—'),btn('编辑','faq',pair(c),'small')]),'暂无可配置的群组');}
  function primary(){
    if(!bots().length)return '<button class="btn primary" data-go="accounts">连接机器人</button>';
    if(view==='joined')return btn('＋ 授权群组','authorize','','primary');
    if(view==='invitations')return btn('＋ 创建邀请','invite','','primary');
    if(tab==='faq')return btn('配置 FAQ','faq','','primary');
    if(view==='tasks')return '<button class="btn primary" data-go="messages">＋ 新建群发</button>';
    return btn(view==='subscribers'?`${icon('plus')} 添加私信任务`:'＋ 新建群发','job-form','','primary');
  }
  function mountAccountOverview(panel){
    const connections={connected:'已连接',restoring:'恢复连接中',relogin:'待重新登录',offline:'未连接'};
    const pageSize=50;
    let accounts=[], page=1;
    panel.innerHTML=`<div class="panel-title"><h2>个人账号总览</h2><button class="btn" type="button" data-refresh>${icon('refresh-cw')} 刷新</button></div>
      <div class="community-schedule community-filters">
        <label class="community-field">搜索账号<input class="field" type="search" placeholder="名称、用户名或 ID"></label>
        <label class="community-field">连接状态<select class="field">${opt('','全部状态')}${Object.entries(connections).map(([key,label])=>opt(key,label)).join('')}</select></label>
      </div>
      <p class="sub" role="status"></p>
      <p class="community-error" role="alert" hidden></p>
      <div data-accounts></div>
      <div class="community-schedule" data-pagination hidden>
        <button class="btn" type="button" data-previous>上一页</button>
        <span data-page></span>
        <button class="btn" type="button" data-next>下一页</button>
      </div>`;
    const search=panel.querySelector('input'), filter=panel.querySelector('select');
    const statusLine=panel.querySelector('[role="status"]'), errorLine=panel.querySelector('[role="alert"]');
    const results=panel.querySelector('[data-accounts]'), pagination=panel.querySelector('[data-pagination]');
    const refresh=panel.querySelector('[data-refresh]');
    const previous=panel.querySelector('[data-previous]'), next=panel.querySelector('[data-next]');
    const pageLabel=panel.querySelector('[data-page]');

    function renderAccounts(){
      const query=search.value.trim().replace(/^@/,'').toLowerCase();
      const visible=accounts.filter(account=>(!filter.value||account.connection===filter.value)&&account.searchText.includes(query));
      const pages=Math.max(1,Math.ceil(visible.length/pageSize));
      page=Math.min(page,pages);
      statusLine.textContent=`共 ${accounts.length} 个账号 · 符合筛选 ${visible.length} 个`;
      const rows=visible.slice((page-1)*pageSize,page*pageSize).map(account=>[
        esc(account.label),
        esc(account.username ? `@${account.username}` : '—'),
        esc(account.userId || '—'),
        pill(connections[account.connection],account.connection==='connected'?'green':account.connection==='offline'?'gray':'orange'),
        date(account.profileUpdatedAt),
      ]);
      results.innerHTML=table(['账号','用户名','Telegram ID','连接状态','资料更新时间'],rows,accounts.length?'没有匹配的账号':'暂无个人账号');
      pagination.hidden=pages===1;
      pageLabel.textContent=`第 ${page} / ${pages} 页`;
      previous.disabled=page===1;
      next.disabled=page===pages;
    }

    async function loadAccounts(){
      refresh.disabled=true;
      errorLine.hidden=true;
      statusLine.textContent='正在读取本地账号状态…';
      try{
        const data=await ctx.api('/api/user-accounts');
        if(!panel.isConnected)return;
        accounts=data.accounts.map(account=>{
          const name=[account.firstName,account.lastName].filter(Boolean).join(' ');
          const alias=account.persona?.alias;
          const connection=account.connected?'connected':Object.hasOwn(connections,account.connection)?account.connection:'offline';
          return {label:alias||name||account.username||account.userId||'未命名账号',
            username:account.username,userId:account.userId,profileUpdatedAt:account.profileUpdatedAt,connection,
            searchText:[alias,name,account.username,account.userId].join(' ').toLowerCase()};
        });
        renderAccounts();
      }catch(error){
        if(!panel.isConnected)return;
        statusLine.textContent=accounts.length?'下方显示上次读取的状态。':'';
        errorLine.textContent=`读取账号失败。${error.message}`;
        errorLine.hidden=false;
      }finally{
        refresh.disabled=false;
      }
    }

    search.oninput=filter.onchange=()=>{page=1;renderAccounts();};
    previous.onclick=()=>{page--;renderAccounts();};
    next.onclick=()=>{page++;renderAccounts();};
    refresh.onclick=loadAccounts;
    void loadAccounts();
  }
  function draw(){
    const [label,,tabs]=names();
    ctx.crumb.textContent=`工作台 / ${label}`;
    const tabsMarkup=`<div class="community-tabs" aria-label="${label}">${tabs.map(([key,name])=>`<button type="button" class="${tab===key?'active':''}" ${tab===key?'aria-current="page"':''} data-community="tab" data-key="${key}">${name}</button>`).join('')}</div>`;
    if(view==='messages'&&tab==='speakers'){
      let panel=ctx.content.querySelector('#broadcast-speakers');
      if(!panel){
        ctx.content.innerHTML=`<div id="community-view">${ctx.heading(label,'')}${tabsMarkup}<div id="broadcast-speakers"></div></div>`;
        panel=ctx.content.querySelector('#broadcast-speakers');
      }
      PersonalChats.start(panel,true);
      return;
    }
    PersonalChats.stop();
    if(view==='messages'&&tab==='account-overview'){
      if(ctx.content.querySelector('#broadcast-accounts'))return;
      ctx.content.innerHTML=`<div id="community-view">${ctx.heading(label,'')}${tabsMarkup}<section class="panel community-panel" id="broadcast-accounts" aria-label="个人账号总览"></section></div>`;
      mountAccountOverview(ctx.content.querySelector('#broadcast-accounts'));
      return;
    }
    if((view==='subscribers'&&['personal','notice-history'].includes(tab))||(view==='messages'&&tab==='notices')){
      if(ctx.content.querySelector(`#personal-notices[data-tab="${tab}"]`)) return;
      ctx.content.innerHTML=`<div id="community-view">${ctx.heading(label,'')}${tabsMarkup}<section class="panel community-panel" id="personal-notices" data-tab="${tab}" aria-label="${tab==='personal'?'个人账号私信':'个人执行历史'}"></section></div>`;
      const panel=ctx.content.querySelector('#personal-notices');
      if(typeof PersonalNotices==='undefined') {panel.textContent='个人私信任务需要新版工作台，请重启服务。';return;}
      PersonalNotices.mount(panel,{history:tab==='notice-history',ai:()=>ctx.liveState.ai?.enabled});
      return;
    }
    if(view==='messages'&&tab==='publication-history'){
      if(ctx.content.querySelector('#publication-history')) return;
      ctx.content.innerHTML=`<div id="community-view">${ctx.heading(label,'')}${tabsMarkup}<section class="panel community-panel" id="publication-history" aria-label="个人执行历史"></section></div>`;
      PersonalPublications.mountHistory(ctx.content.querySelector('#publication-history'));
      return;
    }
    if(view==='messages'&&tab==='personal'){
      if(ctx.content.querySelector(`#personal-publications[data-mode="${view}"]`)) return;
      ctx.content.innerHTML=`<div id="community-view">${ctx.heading(label,'')}${tabsMarkup}<section class="panel community-panel" id="personal-publications" data-mode="${view}" aria-label="个人账号发布"></section></div>`;
      PersonalPublications.mount(ctx.content.querySelector('#personal-publications'), { ai:()=>ctx.liveState.ai?.enabled });
      return;
    }
    let taskSummary = '';
    if (view === 'tasks' && tab === 'jobs') {
      const rows = jobs().filter(job => job.state !== 'archived');
      const buckets = [
        ['计划中', ['queued'], 'calendar-days'],
        ['发送中', ['running','pausing'], 'send'],
        ['已暂停', ['paused'], 'pause'],
        ['已完成', ['completed'], 'circle-check']
      ];
      taskSummary = `<dl class="task-summary" aria-label="当前筛选下的任务统计">${buckets.map(([label, states, symbol]) => `<div><dt>${icon(symbol)}${label}</dt><dd>${rows.filter(job => states.includes(job.state)).length}</dd></div>`).join('')}</dl>`;
    }
    const content=({jobs:taskList,history,calendar,groups,contacts:()=>contacts(false),blacklist:()=>contacts(true),live:()=>groupEvents(false),stats:()=>groupEvents(true),faq,links:()=>links(false),requests:()=>links(true),drafts:()=>table(['任务','目标','时间','状态'],ctx.tasks.slice().reverse().map(t=>[esc(t.title),esc(t.target),esc(t.created),esc(t.state)]),'暂无本地草稿')})[tab]();
    const subscribeLink=view==='subscribers'&&bots().length&&tab!=='contacts'?btn(`${icon('link')} 订阅链接`,'subscription-link'):'';
    ctx.content.innerHTML=`<div id="community-view">${ctx.heading(label,'',btn(`${icon('refresh-cw')} 刷新`,'refresh')+subscribeLink+primary())}${tabsMarkup}${taskSummary}<section class="panel community-panel">${content}</section></div>`;
  }
  function form(title,body,submit,action){
    ctx.showModal(`<h3>${esc(title)}</h3><form id="community-form"><div class="community-form-content">${body}</div><p class="community-error" role="alert" hidden></p><div class="modal-actions"><button class="btn" type="button" data-close>取消</button><button class="btn primary" type="submit">${submit}</button></div></form>`);
    const f=document.querySelector('#community-form');
    f.onsubmit=async e=>{
      e.preventDefault();const b=f.querySelector('[type=submit]'), msg=f.querySelector('[role=alert]');b.disabled=true;msg.hidden=true;
      try{await action(new FormData(f));ctx.closeModal();ctx.toast('已保存');await ctx.loadLive(true);}catch(e){msg.hidden=false;msg.textContent=e.message;}finally{b.disabled=false;}
    };
    return f;
  }
  const botOptions=(chosen=botFilter)=>bots().map(b=>opt(b.id,botName(b.id),chosen)).join('');
  const groupOptions=(groups,chosen='')=>groups.map(c=>opt(pair(c),`${c.title} · ${botName(c.botId)}`,chosen)).join('');
  const split=id=>{const [botId,chatId]=id.split(':');return {botId,chatId};};
  const getGroup=id=>chats().find(c=>pair(c)===id);
  function privateJobForm(job){
    const selectedBot=job?.botId||botFilter||bots()[0]?.id||'';
    const time=job?.scheduleAt&&Date.parse(job.scheduleAt)>Date.now()?new Date(Date.parse(job.scheduleAt)+28800000).toISOString().slice(0,16):'';
    ctx.showModal(`<h3>${job?'编辑':'添加'}私信任务</h3><form id="private-job-form">
      <div class="community-form-content" data-direct="edit">
        <div class="direct-form-fields">${field('执行机器人',select('botId',botOptions(selectedBot),`aria-label="执行机器人" ${job?'disabled':''}`))}${field('任务名称',`<input class="field" name="name" required maxlength="80" value="${esc(job?.name||'')}">`)}</div>
        ${field('发送时间（UTC+8，留空为立即）',`<input class="field" name="scheduleAt" type="datetime-local" value="${esc(time)}">`)}
        ${field('私信正文',`<textarea class="field" name="text" maxlength="3500" rows="4" required>${esc(job?.text||'')}</textarea>`)}
        <fieldset class="community-targets direct-targets"><legend>已订阅收件人 <span data-direct="count"></span></legend><input class="field" type="search" aria-label="搜索已订阅收件人" placeholder="搜索姓名或用户名"><div data-direct="recipients"></div></fieldset>
      </div>
      <div data-direct="preview" class="direct-preview" hidden></div><p data-direct="error" class="community-error" role="alert" hidden></p>
      <div class="modal-actions"><button type="button" class="btn" data-close>取消</button><button type="button" class="btn" data-direct="back" hidden>返回编辑</button><button type="submit" class="btn primary" data-direct="submit">${icon('eye')} 预览任务</button></div></form>`);
    const f=document.querySelector('#private-job-form');
    const el=Object.fromEntries([...f.querySelectorAll('[data-direct]')].map(n=>[n.dataset.direct,n]));
    const search=f.querySelector('input[type=search]');
    const eligible=()=>chats().filter(c=>c.botId===f.elements.botId.value&&subscribed(c));
    const targets=new Set(eligible().filter(c=>job?.chatIds?.includes(c.id)).map(c=>c.id));
    let payload, submitting=false;
    const status=message=>{el.error.hidden=!message;el.error.textContent=message;};
    const count=()=>{el.count.textContent=`已选 ${targets.size} 位`;};
    const draw=()=>{
      const q=search.value.trim().toLowerCase();
      const people=eligible().filter(c=>`${c.title} ${c.username||''}`.toLowerCase().includes(q));
      el.recipients.innerHTML=people.length?people.map(c=>`<label class="check"><input type="checkbox" value="${esc(c.id)}" ${targets.has(c.id)?'checked':''}><span>${esc(c.title)}${c.username?` <small>@${esc(c.username)}</small>`:''}</span></label>`).join(''):`<div class="direct-empty">${q?'未找到匹配的收件人':'此机器人暂无已订阅收件人'}</div>`;
      count();
    };
    search.oninput=draw;
    f.elements.botId.onchange=()=>{targets.clear();search.value='';status('');draw();};
    el.recipients.onchange=event=>{
      const box=event.target;
      if (box.type!=='checkbox') return;
      if (box.checked) targets.add(box.value);else targets.delete(box.value);
      status('');count();
    };
    el.back.onclick=()=>{payload=null;el.edit.hidden=false;el.preview.hidden=el.back.hidden=true;el.submit.innerHTML=`${icon('eye')} 预览任务`;status('');f.elements.text.focus();};
    f.onsubmit=async event=>{
      event.preventDefault();
      if (submitting) return;
      status('');
      if (!payload) {
        const recipients=eligible().filter(c=>targets.has(c.id));
        const {botId,name,text,scheduleAt}=f.elements;
        if (!name.value.trim()||!text.value.trim()||!recipients.length) {status('请填写任务名称、私信正文，并选择已订阅收件人');return;}
        const sendAt=scheduleAt.value?new Date(`${scheduleAt.value}:00+08:00`):null;
        if (sendAt&&(!Number.isFinite(sendAt.getTime())||sendAt.getTime()<=Date.now())) {status('请选择未来的发送时间');return;}
        payload={id:job?.id,type:'subscription',botId:botId.value,name:name.value.trim(),text:text.value.trim(),chatIds:recipients.map(c=>c.id),scheduleAt:sendAt?.toISOString()||null};
        el.preview.innerHTML=`<dl class="personal-profile"><dt>任务名称</dt><dd>${esc(payload.name)}</dd><dt>发送机器人</dt><dd>${esc(botName(payload.botId))}</dd><dt>发送时间</dt><dd>${sendAt?esc(date(sendAt))+' (UTC+8)':'立即加入队列'}</dd><dt>收件人</dt><dd>${recipients.length} 位</dd></dl><ul class="direct-recipients">${recipients.map(c=>`<li>${esc(c.title)}${c.username?` · @${esc(c.username)}`:''}</li>`).join('')}</ul><pre class="community-message direct-message">${esc(payload.text)}</pre>`;
        el.edit.hidden=true;el.preview.hidden=el.back.hidden=false;el.submit.innerHTML=`${icon('send')} ${job?'确认保存':'确认创建任务'}`;el.back.focus();return;
      }
      submitting=true;el.submit.disabled=el.back.disabled=true;
      try {await post('job',payload);if(f.isConnected)ctx.closeModal();ctx.toast('私信任务已保存');await ctx.loadLive(true);}
      catch(error){status(error.message);}
      finally{el.submit.disabled=el.back.disabled=false;submitting=false;}
    };
    draw();
  }
  function jobForm(id){
    const j=ctx.liveJobs.find(j=>j.id===id), type=j?.type||names()[1]||'group-broadcast';
    if(type==='subscription') return privateJobForm(j);
    const f=form(`${j?'编辑':'新建'}${types[type]}`,field('执行机器人',select('botId',botOptions(j?.botId||botFilter),j?'disabled':''))+
      field('任务名称',`<input class="field" name="name" required maxlength="80" value="${esc(j?.name||'')}">`)+
      field('发送时间 (UTC+8，留空为立即)',`<input class="field" name="scheduleAt" type="datetime-local" value="${j?.scheduleAt&&Date.parse(j.scheduleAt)>Date.now()?new Date(Date.parse(j.scheduleAt)+28800000).toISOString().slice(0,16):''}">`)+
      (type==='topic'?`<label class="check"><input name="repeat" type="checkbox" ${j?.repeat?'checked':''}>每日重复</label>`:'')+
      field('消息内容',`<textarea class="field" id="community-message" name="text" rows="5" maxlength="3500" required>${esc(j?.text||'')}</textarea>`)+
      (ctx.liveState.ai?.enabled?'<div class="actions"><button type="button" class="btn small" id="community-ai">AI 生成草稿</button></div>':'')+
      '<fieldset class="community-targets"><legend>发送目标</legend><div id="community-targets"></div></fieldset>',j?'保存':'创建任务',d=>post('job',{id:j?.id,type,botId:j?.botId||d.get('botId'),name:d.get('name'),text:d.get('text'),chatIds:d.getAll('target'),repeat:d.has('repeat'),scheduleAt:d.get('scheduleAt')?new Date(`${d.get('scheduleAt')}:00+08:00`).toISOString():null}));
    const choose=()=>{const available=chats().filter(c=>c.botId===f.elements.botId.value&&(type==='subscription'?subscribed(c):present(c)&&c.authorized&&c.posting));f.querySelector('#community-targets').innerHTML=available.length?available.map(c=>`<label class="check"><input type="checkbox" name="target" value="${esc(c.id)}" ${j?.chatIds?.includes(c.id)?'checked':''}>${esc(c.title)}</label>`).join(''):'<p>没有可发送的目标</p>';};
    f.elements.botId.onchange=choose;choose();
    const draft=f.querySelector('#community-ai');
    if(draft)draft.onclick=async()=>{
      const prompt=window.prompt('草稿要求');if(!prompt?.trim())return;
      draft.disabled=true;
      try{const r=await ctx.api('/api/ai/draft',{method:'POST',body:JSON.stringify({prompt})});f.elements.text.value=String(r.text).slice(0,3500);}catch(e){ctx.toast(e.message);}finally{draft.disabled=false;}
    };
  }
  async function copy(value){
    try{await navigator.clipboard.writeText(value);ctx.toast('链接已复制');}
    catch{ctx.showModal(`<h3>复制链接</h3>${field('链接',`<input class="field" readonly value="${esc(value)}">`)}<div class="modal-actions"><button class="btn" data-close>关闭</button></div>`);}
  }
  async function run(b){
    const action=b.dataset.community,id=b.dataset.key;
    if(action==='tab'){tab=id;if(view==='messages')window.history.replaceState(null,'',broadcastHashes[tab]||'#broadcast');selected.clear();query='';draw();return;}
    if(action==='refresh'){await ctx.loadLive(true);return;}
    if (action === 'bulk-history-detail') {
      const { run } = await ctx.api('/api/user-accounts/bulk-history?id=' + encodeURIComponent(id));
      if (view === 'tasks' && tab === 'history') showBulkHistory(run);
      return;
    }
    if(action==='job-form'){jobForm(id);return;}
    if(action==='job-detail'){
      const j=ctx.liveJobs.find(j=>j.id===id);if(!j)return;
      ctx.showModal(`<h3>${esc(jobName(j))}</h3><p>${esc(botName(j.botId))} · ${esc(status[j.state])} · ${date(j.scheduleAt)}</p><pre class="community-message">${esc(j.text)}</pre><p>${esc(j.chatIds?.map(chat=>chatTitle(j.botId,chat)).join('、'))}</p><div class="modal-actions"><button class="btn" data-close>关闭</button></div>`);return;
    }
    if(action.startsWith('job-')){
      const mode=action.slice(4), ids=id?[id]:[...selected];
      if(!ids.length||(['archive','cancel'].includes(mode)&&!window.confirm(prompts[mode])))return;
      await jobPayload(ids,mode);selected.clear();await ctx.loadLive(true);return;
    }
    if(action==='month'){const [y,m]=month.split('-').map(Number);month=new Date(Date.UTC(y,m-1+Number(id),1)).toISOString().slice(0,7);draw();return;}
    if(action==='calendar-day'){
      ctx.showModal(`<h3>${esc(id)}</h3>${scheduled(id).map(j=>`<div class="community-schedule">${title(jobName(j),botName(j.botId))}${state(j.state)}${btn('查看','job-detail',j.id,'small')}</div>`).join('')}<div class="modal-actions"><button class="btn" data-close>关闭</button></div>`);return;
    }
    if(action==='authorize'){
      const g=getGroup(id);
      form('授权群组',field('执行机器人',select('botId',botOptions(g?.botId||botFilter)))+field('群组 ID、@用户名或公开链接',`<input class="field" name="chatId" value="${esc(g?.id||'')}" required maxlength="120">`),'核验并授权',d=>post('group-authorize',Object.fromEntries(d)));return;
    }
    if(action==='group-detail'){
      const c=getGroup(id);if(!c)return;
      ctx.showModal(`<h3>${esc(c.title)}</h3><dl class="personal-profile"><dt>群组 ID</dt><dd>${esc(c.id)}</dd><dt>机器人</dt><dd>${esc(botName(c.botId))}</dd><dt>成员数</dt><dd>${esc(c.members??'—')}</dd><dt>权限</dt><dd>${c.posting?'可发言':'发言未授权'} · ${c.inviting?'可邀请':'邀请未授权'}</dd></dl><div class="modal-actions">${present(c)?btn('同步资料','group-sync',id)+(!c.authorized?btn('授权','authorize',id,'primary'):'')+btn('退出','group-leave',id,'danger'):''}<button class="btn" data-close>关闭</button></div>`);return;
    }
    if(['group-sync','group-leave'].includes(action)){
      if(action==='group-leave'&&!window.confirm('确定让该机器人退出群组？'))return;
      await post(action,split(id));ctx.closeModal();await ctx.loadLive(true);return;
    }
    if(action==='export'){
      const rows=groupRows().map(c=>/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(c.username)?`https://t.me/${c.username}`:c.id);
      if(!rows.length){ctx.toast('没有可导出的群组');return;}
      const href=URL.createObjectURL(new Blob([[...new Set(rows)].join('\n')],{type:'text/plain;charset=utf-8'}));const a=document.createElement('a');a.href=href;a.download='telegram-groups.txt';a.click();setTimeout(()=>URL.revokeObjectURL(href),1000);return;
    }
    if(action==='faq'||action==='invite'){
      const isFaq=action==='faq', groups=isFaq?faqGroups():chats().filter(c=>present(c)&&c.authorized&&c.inviting&&check(c));
      if(!groups.length){ctx.toast('暂无具备所需权限的已授权群组');return;}
      const options=select('group',groupOptions(groups,id));
      const f=form(isFaq?'配置群内 /faq':'创建入群申请链接',field('目标群组',options)+(isFaq?field('回复（留空停用）','<textarea class="field" name="text" maxlength="3500" rows="5"></textarea>'):field('邀请名称','<input class="field" name="name" maxlength="32" required>')+field('有效期',select('days',[1,3,7,30].map(d=>opt(d,`${d} 天`,7)).join('')))),isFaq?'保存':'创建',d=>post(isFaq?'faq':'invite-create',{...split(d.get('group')),text:d.get('text'),name:d.get('name'),days:Number(d.get('days'))}));
      if(isFaq){const set=()=>{f.elements.text.value=getGroup(f.elements.group.value)?.faq||'';};f.elements.group.onchange=set;set();}return;
    }
    if(action==='copy-invite'){const i=(info().invites||[]).find(i=>i.id===id);if(i)await copy(i.link);return;}
    if(action==='revoke'||action.startsWith('review-')){
      if(!window.confirm(({revoke:'撤销邀请链接？','review-approve':'批准入群申请？','review-decline':'拒绝入群申请？'})[action]))return;
      await post(action==='revoke'?'invite-revoke':'invite-review',{id,mode:action.slice(7)});await ctx.loadLive(true);return;
    }
    if(action.startsWith('contact-')){await post('moderate-contact',{...split(id),mode:action.slice(8)});await ctx.loadLive(true);return;}
    if(action==='subscription-link'){
      ctx.showModal(`<h3>订阅链接</h3>${bots().filter(b=>b.username&&(!botFilter||b.id===botFilter)).map(bot=>`<div class="community-schedule">${title(botName(bot.id),`https://t.me/${bot.username}?start=subscribe`)}${btn('复制','copy-subscription',bot.id,'small')}</div>`).join('')}<div class="modal-actions"><button class="btn" data-close>关闭</button></div>`);return;
    }
    if(action==='copy-subscription'){const b=bots().find(b=>b.id===id);if(b?.username)await copy(`https://t.me/${b.username}?start=subscribe`);}
  }
  document.addEventListener('click',async e=>{
    const b=e.target.closest('button[data-community]');if(!b||b.disabled||!ctx)return;
    b.disabled=true;try{await run(b);}catch(e){ctx.toast(e.message);}finally{b.disabled=false;}
  });
  document.addEventListener('input',e=>{
    const el=e.target;if(el.id!=='community-query')return;
    const cursor=el.selectionStart;query=el.value;selected.clear();draw();const next=document.querySelector('#community-query');next.focus();next.setSelectionRange(cursor,cursor);
  });
  document.addEventListener('change',e=>{
    const el=e.target;
    if(el.id==='community-bot')botFilter=el.value;
    else if(el.id==='community-history-source')historySource=el.value;
    else if(el.id==='community-type')typeFilter=el.value;
    else if(el.id==='community-group')groupFilter=el.value;
    else if(el.id==='community-sort')sort=el.value;
    else if(el.id==='community-select-all'){selected.clear();if(el.checked)jobs().filter(j=>j.state!=='archived').slice(0,100).forEach(j=>selected.add(j.id));draw();return;}
    else if(el.dataset.jobSelection){if(el.checked&&selected.size===100){el.checked=false;return;}if(el.checked)selected.add(el.dataset.jobSelection);else selected.delete(el.dataset.jobSelection);draw();return;}
    else return;
    selected.clear();draw();
  });
  const broadcastHashes={'account-overview':'#broadcast-accounts',speakers:'#broadcast-speakers',notices:'#broadcast-notices','publication-history':'#broadcast-history'};
  return {has:v=>Object.hasOwn(modes,v),hasSelection:()=>!!selected.size,render(v,c){ctx=c;if(v!==view){view=v;tab=modes[v][2][0][0];query='';typeFilter='';groupFilter='';sort='';selected.clear();}if(v==='messages'){const hashTab=Object.keys(broadcastHashes).find(key=>broadcastHashes[key]===location.hash);if(hashTab)tab=hashTab;else if(Object.hasOwn(broadcastHashes,tab))tab='personal';}draw();}};
})();
