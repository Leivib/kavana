// Kavana pen v2 (Puck.js). Same sync format as the current Kavana app.
var S=require("Storage");
var MOVE=1800,LR=2600,TAP=6000,STILL_PRE=1500,PAUSE_MS=12000,AUTOSTOP_MS=1200000;
var rec=false,f=null,lx=null,ly=0,lz=0,lastMove=0,paused=false,btnT=0;
var lastLR=0,minStart=0,mLines=0,mSpk=0,mMove=0,mN=0,quietN=0;
var tap1=0,lastMark=0,nMarks=0,nPauses=0,nClicks=0,low=false,startT=0;
function sig(led){led.set();setTimeout(function(){led.reset();var c=0,iv=setInterval(function(){digitalPulse(led,1,60);if(++c>=3)clearInterval(iv);},180);},1000);}
function put(o,essential){try{var s=JSON.stringify(o)+"\n";var free=S.getFree();if(free<3000)low=true;if(free<600&&!essential)return;if(f)f.write(s);}catch(e){}}
function flushMin(now){if(mN>0)put({ev:"m",t:minStart,l:mLines,s:mSpk,mv:Math.round(100*mMove/mN)},false);minStart=now;mLines=0;mSpk=0;mMove=0;mN=0;}
function startSess(){try{f=S.open("kav","a");}catch(e){f=null;}rec=true;low=false;var now=Date.now();startT=now;lastMove=now;paused=false;lx=null;quietN=0;tap1=0;lastMark=0;nMarks=0;nPauses=0;nClicks=0;lastLR=0;minStart=now;mLines=0;mSpk=0;mMove=0;mN=0;try{S.writeJSON("kavmeta",{sid:"p"+now,start:now});}catch(e){}Puck.accelOn(26);sig(LED2);}
function stopSess(endT){rec=false;try{Puck.accelOff();}catch(e){}var now=Date.now();try{flushMin(now);var m=S.readJSON("kavmeta",1)||{};put({ev:"session_end",sid:m.sid,start:m.start,end:endT||now,low:low?1:0},true);}catch(e){}f=null;sig(LED1);}
Puck.on("accel",function(a){if(!rec)return;var now=Date.now();
 if(lx===null){lx=a.acc.x;ly=a.acc.y;lz=a.acc.z;return;}
 var dx=a.acc.x-lx,dy=a.acc.y-ly,dz=a.acc.z-lz;lx=a.acc.x;ly=a.acc.y;lz=a.acc.z;
 var mag=Math.abs(dx)+Math.abs(dy)+Math.abs(dz),xy=Math.abs(dx)+Math.abs(dy);
 if(now-minStart>=60000)flushMin(now);
 mN++;if(xy>MOVE)mMove++;
 // double tap = two sharp spikes after a moment of stillness
 if(mag>TAP){mSpk++;
  if(tap1&&now-tap1>=150&&now-tap1<=500){if(now-lastMark>3000&&nMarks<20){lastMark=now;nMarks++;put({ev:"mark",t:now},false);}tap1=0;}
  else if(quietN>=5){tap1=now;}
 }
 if(tap1&&now-tap1>500)tap1=0;
 if(mag<STILL_PRE)quietN++;else quietN=0;
 // moving / line returns / pauses
 if(xy>MOVE){lastMove=now;paused=false;
  if(Math.abs(dx)>LR&&now-lastLR>1500&&mLines<30){lastLR=now;mLines++;}
 }else{
  if(!paused&&now-lastMove>PAUSE_MS){paused=true;if(nPauses<60){nPauses++;put({ev:"pause",t:lastMove},false);}}
  if(now-lastMove>AUTOSTOP_MS)stopSess(lastMove);
 }
});
setWatch(function(e){if(e.state){btnT=e.time;return;}
 if(e.time-btnT>0.6){if(rec)stopSess();else startSess();}
 else if(rec){if(nClicks<50){nClicks++;put({ev:"click",t:Date.now()},false);}digitalPulse(LED3,1,80);}
 else digitalPulse(LED1,1,150);
},BTN,{edge:"both",debounce:40,repeat:true});
Object.defineProperty(global,"E",{get:function(){
 if(rec)flushMin(Date.now());
 try{var rf=S.open("kav","r"),l;while((l=rf.readLine())!==undefined){
  var o=null;try{o=JSON.parse(l);}catch(x){}
  if(o&&o.ev==="m"){for(var i=0;i<o.l;i++)Bluetooth.println(JSON.stringify({ev:"line_return",t:o.t+Math.round((i+0.5)*60000/Math.max(o.l,1))}));Bluetooth.println(JSON.stringify({ev:"minute",t:o.t,l:o.l,s:o.s,mv:o.mv}));}
  else Bluetooth.print(l);}}catch(x){}
 if(rec){var m=S.readJSON("kavmeta",1)||{};Bluetooth.println(JSON.stringify({ev:"session_end",sid:m.sid,start:m.start,end:Date.now()}));}
 Bluetooth.println(JSON.stringify({ev:"puck_now",t:Date.now(),free:S.getFree()}));
 Bluetooth.println("END");
 if(!rec){try{S.open("kav","r").erase();}catch(x){}}
 return "";}});
