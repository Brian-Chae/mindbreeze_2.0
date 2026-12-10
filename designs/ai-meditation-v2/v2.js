'use strict';
const screens = {start:'시작',voice:'음성 대화',text:'글 대화',transition:'명상 전환',prepare:'명상 준비',play:'명상 재생',failure:'낭독 불러오기 실패',finish:'마침',crisis:'위기 안내'};
const sizes = {auto:['현재 창'],mobile:['모바일',390,844],tablet:['태블릿 세로',834,1194],wide:['태블릿 가로',1024,768],desktop:['데스크톱',1440,900],compact:['데스크톱 1280',1280,900]};
const params = new URLSearchParams(location.search);
const root = document.querySelector('#root');
let screen = Object.hasOwn(screens,params.get('screen')) ? params.get('screen') : 'start';
const esc = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const tags = ['피곤한 하루','목과 어깨 긴장','힘든 몸 상태'];
const steps = ['도입','호흡 안정','몸의 감각 살피기','돌아오기','짧은 마무리','일상으로 돌아오기'];
const lines = ['자세를 편하게 하고, 바닥에 닿은 몸의 무게를 느껴봅니다.','목덜미와 어깨 주변이 단단하게 뭉쳐 있는 느낌을 그대로 바라봅니다','숨이 오갈 때 어깨의 감각이 어떤지 잠시 머물러 봅니다.'];
const paths = {mic:'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 11a7 7 0 0 0 14 0 M12 18v4',text:'M3 5h18v13H8l-5 3z',play:'m8 4 12 8-12 8z',pause:'M8 5v14 M16 5v14',prev:'m15 5-7 7 7 7',next:'m9 5 7 7-7 7',retry:'M4 10a8 8 0 1 1 0 5 M4 4v6h6',shield:'m12 2 8 3v6c0 6-8 11-8 11S4 17 4 11V5z'};
function icon(name){return name ? '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[name]+'"/></svg>' : ''}
function button(label,action,primary=false,symbol=''){return '<button type="button" data-act="'+action+'" class="'+(primary?'primary':'')+'">'+icon(symbol)+label+'</button>'}
function review(){
  root.innerHTML='<nav class="review" aria-label="시안 선택"><select aria-label="화면"></select><select aria-label="뷰포트"></select></nav><div class="preview"><iframe title="명상 화면"></iframe></div>';
  const [scene,device]=root.querySelectorAll('select'), frame=root.querySelector('iframe');
  for(const [id,label] of Object.entries(screens)) scene.add(new Option(label,id));
  for(const [id,[label]] of Object.entries(sizes)) device.add(new Option(label,id));
  scene.value=screen;
  function size(){
    const [,w,h]=sizes[device.value], width=w||innerWidth, height=h||Math.max(600,innerHeight-root.querySelector('nav').offsetHeight);
    const scale=Math.min(1,innerWidth/width);
    Object.assign(frame.style,{width:width+'px',height:height+'px',transform:'scale('+scale+')'});
    frame.parentElement.style.height=height*scale+'px';
  }
  function open(){frame.src='index.html?scene=1&screen='+scene.value;size()}
  scene.onchange=open;device.onchange=size;window.addEventListener('resize',size);
  window.addEventListener('message',e=>{if(e.source===frame.contentWindow && Object.hasOwn(screens,e.data?.screen)) scene.value=e.data.screen});
  const groups=document.createElement('div');
  groups.className='tabs';
  function tabRow(select,options,label){
    const group=document.createElement('div');
    group.setAttribute('aria-label',label);group.setAttribute('role','group');
    for(const [value,name] of options){
      const tab=document.createElement('button');
      tab.textContent=name;tab.dataset.value=value;
      tab.onclick=()=>{select.value=value;select.dispatchEvent(new Event('change'));sync()};
      group.append(tab);
    }
    function sync(){for(const tab of group.children)tab.setAttribute('aria-pressed',tab.dataset.value===select.value)}
    select.addEventListener('change',sync);window.addEventListener('message',sync);sync();groups.append(group);
  }
  tabRow(scene,Object.entries(screens),'화면 선택');
  tabRow(device,Object.entries(sizes).map(([k,v])=>[k,v[0]]),'뷰포트 선택');
  root.querySelector('nav').append(groups);
  open();
}
let minutes=5, muted=false, paused=false, ready=true, feeling='', custom='', chat=[], sentence=1, seconds=92, timer, tick;
const pillTags=()=>tags.map(t=>'<span class="tag">'+t+'</span>').join('');
const title=()=>'편안하게 어깨 힘 빼기 · '+minutes+'분';
const clock=n=>Math.floor(n/60)+':'+String(n%60).padStart(2,'0');
const bar=(n,label)=>'<div class="progress" role="progressbar" aria-label="'+label+'" aria-valuenow="'+n+'" aria-valuemin="0" aria-valuemax="100"><i style="width:'+n+'%"></i></div>';
const row=body=>'<div class="actions">'+body+'</div>';
const bubble=(s,mine)=>'<div class="bubble'+(mine?' mine':'')+'"><span class="speaker">'+(mine?'나':'AI 명상 친구')+'</span><p>'+esc(s)+'</p></div>';
function content(){
  switch(screen){
    case 'start':return ['AI 명상 친구','오늘 하루 어땠어요?','<p>편하게 몇 마디 나누면<br>지금 몸과 마음에 맞는 명상을 만들어 드려요.</p>',row(button('말로 시작하기','voice',true,'mic')+button('글로 할게요','text',false,'text'))+'<small>AI와 나누는 대화예요 · 음성 원본은 저장하지 않아요.</small>'];
    case 'voice':return ['대화 중 · 01:12',muted?'마이크가 꺼져 있어요':'듣고 있어요','<div class="box"><span class="speaker">AI 명상 친구</span><p>오늘 이야기로 몸의 긴장을 푸는 짧은 명상 해 볼까요?</p></div>',row(button('좋아','transition',true)+button(muted?'마이크 켜기':'마이크 끄기','mute',false,'mic')+button('글로','text',false,'text'))];
    case 'text':return ['대화 중','글로 이야기해요','<div class="chat">'+bubble('하루 종일 피곤하고 목과 어깨가 뭉친 느낌이에요.',true)+bubble('오늘 이야기로 몸의 긴장을 푸는 짧은 명상 해 볼까요?',false)+chat.map(m=>bubble(m,true)).join('')+'</div>','<form class="compose"><input maxlength="500" placeholder="하고 싶은 이야기를 적어 보세요" aria-label="메시지 입력"><button class="primary">보내기</button></form>'+row(button('시작하기','transition')+button('5분만','transition'))];
    case 'transition':return ['대화를 마쳤어요','명상으로 이어갈게요',bubble(chat.at(-1)||'좋아.',true)+bubble('좋아요, 지금 이야기로 명상을 만들어 볼게요',false),'<small role="status">잠시 후 명상 준비 화면으로 이동해요.</small>'];
    case 'prepare':return ['명상 준비','오늘 이야기로 명상을 만들고 있어요','<div class="tags">'+pillTags()+'</div><div class="box"><h3>'+title()+'</h3>'+bar(ready?72:24,'명상 생성 진행')+'<p class="meta">'+(ready?'들을 준비가 됐어요 · 남은 부분은 듣는 동안 이어서 준비해요':'명상 구성 중 · 잠시만 기다려 주세요')+'</p></div>',row((ready?button('명상 시작','play',true,'play'):'<button disabled>준비하고 있어요</button>')+button(minutes===5?'10분으로 늘리기':'5분으로 줄이기','duration'))];
    case 'play':return [paused?'일시정지':'낭독 중',title(),'<div class="captions"><p>'+lines[(sentence+2)%3]+'</p><p class="quote">'+lines[sentence]+'</p><p>'+lines[(sentence+1)%3]+'</p></div>',bar(Math.round(seconds/(minutes*60)*100),'재생 진행')+'<div class="times"><span id="elapsed">'+clock(seconds)+'</span><span>'+minutes+':00</span></div>'+row(button('이전 문장','prev',false,'prev')+button(paused?'이어서 듣기':'일시정지','pause',true,paused?'play':'pause')+button('다음 문장','next',false,'next'))];
    case 'failure':return ['일시정지','낭독을 불러오지 못했어요','<p>낭독과 배경음악을 함께 멈췄어요. 다시 시도하면 같은 문장부터 이어서 들어요.</p><div class="box"><span class="speaker">멈춘 문장 · '+clock(seconds)+'</span><p>'+lines[sentence]+'</p></div>',row(button('다시 시도','retry',true,'retry')+button('명상 마치기','finish'))];
    case 'finish':return [minutes+'분 함께했어요','지금은 어때요?','<div class="actions feel">'+['조금 가벼워졌어요','그대로예요','졸려요','직접 쓸게요'].map(t=>'<button data-feel="'+t+'" aria-pressed="'+(feeling===t)+'">'+t+'</button>').join('')+'</div>'+(feeling==='직접 쓸게요'?'<input class="entry" aria-label="지금 느낌 한 마디" maxlength="50" placeholder="한 마디로 적어 보세요" value="'+esc(custom)+'">':'')+'<div class="box"><span class="speaker">오늘의 기록</span><p>'+title()+'</p></div>',row(button('홈으로','start',true))];
    case 'crisis':return ['안전 안내','지금은 대화를 멈출게요','<p>이야기해 주셔서 고마워요. 혼자 견디지 말고, 지금 바로 사람과 이야기해 보세요.</p><div class="box"><span class="speaker">자살예방상담전화</span><h2>109</h2></div>',row('<a class="action" href="tel:+82109?oai_link_source=model_response_hotline">109 전화하기</a>'+button('홈으로','start'))];
  }
}
function render(){
  const [label,heading,body,controls]=content(), elapsed=screen==='finish', active=['play','failure'].includes(screen)?2:screen==='prepare'?0:-1;
  const stage=root.querySelector('.stage');
  stage.dataset.scene=screen;
  stage.style.setProperty('--photo','url(media/background'+(elapsed?1:['play','prepare','failure'].includes(screen)?8:5)+'.webp)');
  root.querySelector('.stagehead').innerHTML='<span class="micro">AI 명상 &nbsp; / &nbsp; '+screens[screen]+'</span>'+(screen==='play'?button('마치기','finish'):'');
  root.querySelector('.scene').innerHTML='<span class="eyebrow">'+label+'</span><h1>'+heading+'</h1>'+body;
  root.querySelector('.foot').innerHTML=controls;
  root.querySelector('.visual').hidden=['text','crisis'].includes(screen);
  const free=elapsed?'2':'3';
  root.querySelector('.topinfo').innerHTML='<span class="statusdot"></span>무료 명상 '+free+'회 남음';
  root.querySelector('.side').innerHTML='<div class="panelhead"><h2>오늘의 명상</h2>'+icon('shield')+'</div><section><h3>오늘 이야기</h3>'+(screen==='start'||screen==='crisis'?'<p class="meta">대화에서 나눈 이야기가 여기에 모여요.</p>':'<div class="tags">'+pillTags()+'</div>')+'</section><section><h3>명상 구성</h3><ol>'+steps.map((s,i)=>'<li class="'+(i===active?'active':'')+'"><span class="step">'+(elapsed||active>i?'✓':i+1)+'</span>'+s+'</li>').join('')+'</ol></section><footer><h3>안전 안내</h3><p>대화는 글로만 저장하고, 내 목소리 원본은 저장하지 않아요.</p>'+button('상담전화 안내','crisis')+'</footer>';
  if(parent!==window) parent.postMessage({screen},'*');
}
function go(next,automatic=false){
  clearTimeout(timer);clearInterval(tick);
  screen=next;
  if(next==='start'){chat=[];minutes=5;seconds=92;sentence=1;feeling='';custom='';muted=false}
  if(next==='failure')paused=true;
  if(next==='play')paused=false;
  if(next==='prepare')ready=!automatic;
  render();
  if(next==='transition')timer=setTimeout(()=>go('prepare',true),2800);
  if(next==='prepare'&&!ready)timer=setTimeout(()=>{ready=true;render()},2400);
  if(next==='play')tick=setInterval(()=>{if(paused)return;seconds++;if(seconds>=minutes*60){go('finish');return}root.querySelector('#elapsed').textContent=clock(seconds);const progress=root.querySelector('.progress');const n=Math.round(seconds/(minutes*60)*100);progress.setAttribute('aria-valuenow',n);progress.firstElementChild.style.width=n+'%'},1000);
}
function app(){
  root.innerHTML='<main class="shell"><header class="top"><div class="brand"><img src="../ai-meditation/assets/logo-white.svg" alt=""><strong>MIND BREEZE</strong><span>AI 대화형 맞춤 명상</span></div><span class="topinfo"></span></header><div class="layout"><article class="stage"><div class="stagehead"></div><div class="visual"><canvas aria-hidden="true"></canvas></div><div class="scene" aria-live="polite"></div><div class="foot"></div></article><aside class="side"></aside></div></main>';
  root.addEventListener('click',e=>{
    const target=e.target.closest('button');if(!target)return;
    if(target.dataset.feel){feeling=target.dataset.feel;render();root.querySelector('.entry')?.focus();return}
    const action=target.dataset.act;
    if(Object.hasOwn(screens,action)){go(action);return}
    if(action==='mute')muted=!muted;
    if(action==='duration')minutes=minutes===5?10:5;
    if(action==='pause')paused=!paused;
    if(action==='next'||action==='prev'){const shift=action==='next'?1:-1;sentence=(sentence+shift+3)%3;seconds=Math.max(0,Math.min(minutes*60-1,seconds+shift*12))}
    if(action==='retry'){go('play');return}
    if(action)render();
  });
  root.addEventListener('input',e=>{if(e.target.matches('.entry'))custom=e.target.value});
  root.addEventListener('submit',e=>{e.preventDefault();const value=e.target.querySelector('input').value.trim();if(!value)return;chat.push(value);if(/^(좋아|응|시작하자)[요.!?\s]*$/.test(value))go('transition');else render()});
  go(screen);
  const voiceLevel=MBWaves.speechSim(4);
  const wave=MBWaves.mount(root.querySelector('canvas'),{variant:'ripple',mode:'speak',seed:4,scale:1});
  wave.setSource(time=>{
    if(screen==='voice')return muted?0:voiceLevel(time);
    if(screen==='failure'||(screen==='play'&&paused))return 0;
    return .1+.07*(1-Math.cos(time*Math.PI/3));
  });
}
if(params.has('scene'))app();else review();
