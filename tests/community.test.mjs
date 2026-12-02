import test from 'node:test';
import assert from 'node:assert/strict';
import { recordConsent, recordRequest, isSubscriber, communityCommands, groupActivity, communitySnapshot } from '../src/community.mjs';

test('subscription requires the user command and observes opt-out and blacklist',()=>{
  const bot={id:'1',username:'example_test_bot'}, c={id:'15',type:'private',inbound:true,subscribed:true};
  const update=text=>recordConsent(c,bot,{text,from:{id:15}});
  assert.equal(isSubscriber(c),false);
  update('/start');assert.equal(isSubscriber(c),false);
  update('/start subscribe');assert.equal(isSubscriber(c),true);
  update('/stop');assert.equal(isSubscriber(c),false);
  update('/subscribe');c.blocked=true;assert.equal(isSubscriber(c),false);
});

test('authorization uses real permissions and applications match only their tracked invite',async()=>{
  const state={chats:[],invites:[],applicants:[],communityEvents:[]}, bot={id:'1',telegramId:1234};
  const room={id:-42,type:'supergroup',title:'测试群'};
  let member={status:'member'};
  const calls=[];
  const api=communityCommands({state,getBot:id=>id==='1'&&bot,getChat:(b,c)=>state.chats.find(x=>x.botId===b&&x.id===c),persist:async()=>{},telegram:async(b,method,payload)=>{
    calls.push([method,payload]);
    return ({getChat:room,getChatMember:member,getChatMemberCount:20,createChatInviteLink:{invite_link:'https://t.me/+Tracked'}})[method] ?? true;
  }});
  const chat={botId:'1',chatId:'-42'};
  await assert.rejects(api('group-authorize',chat),{status:409});
  member={status:'administrator',can_invite_users:true};
  await api('group-authorize',chat);
  await api('invite-create',{...chat,name:'报名',days:7});
  const request={chat:room,from:{id:15,first_name:'用户'},date:Math.floor(Date.now()/1000)};
  recordRequest(state,bot,{...request,invite_link:{invite_link:'https://t.me/+Other'}});
  assert.equal(state.applicants.length,0);
  recordRequest(state,bot,{...request,invite_link:{invite_link:state.invites[0].link}});
  await api('invite-review',{id:state.applicants[0].id,mode:'approve'});
  assert.equal(state.applicants[0].state,'approved');
  assert.deepEqual(calls.at(-1),['approveChatJoinRequest',{chat_id:'-42',user_id:15}]);
  await api('group-leave',chat);assert.equal(state.chats[0].authorized,false);
});

test('activity aggregates in UTC+8 and excludes expired observations',()=>{
  const s={communityEvents:[],invites:[],applicants:[]}, b={id:'1'}, c={id:'-42'};
  groupActivity(s,b,c,'message',Date.now()-86400000*31);
  groupActivity(s,b,c,'join');groupActivity(s,b,c,'join');
  const snapshot=communitySnapshot(s);
  assert.equal(snapshot.events.length,2);
  assert.equal(snapshot.history[0].count,2);
});
