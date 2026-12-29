'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process')

// Execute the production Java policy against small OS fakes. No Android/JUnit dependency.
test('Android multi-host polling, fallback, stale responses, notification ownership and pending deduplication',t=>{
 const compiler=spawnSync('javac',['-version'],{encoding:'utf8',windowsHide:true})
 if(compiler.status!==0)return t.skip('JDK unavailable; Android build still verifies API compatibility')
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-pending-java-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const strings=[...fs.readFileSync(path.join(__dirname,'../android/app/src/main/res/values/strings.xml'),'utf8').matchAll(/<string name="(\w+)">([^<]*)<\/string>/g)]
 const sources={
 ...require('./fixtures/android-multi-poll.cjs'),
 'android/text/TextUtils.java':`package android.text; public class TextUtils {public static String join(String sep,Iterable<String> parts){return String.join(sep,parts);}}`,
 'android/service/notification/StatusBarNotification.java':`package android.service.notification;
 public class StatusBarNotification {private final String tag;public StatusBarNotification(String tag){this.tag=tag;} public String getTag(){return tag;} public int getId(){return 1;}}`,
 'android/os/Build.java':`package android.os; public class Build { public static class VERSION_CODES {public static final int N=24;} public static class VERSION { public static int SDK_INT=36; } }`,
 'android/net/Uri.java':`package android.net; public class Uri { public static Uri parse(String s){return new Uri();} }`,
 'android/content/SharedPreferences.java':`package android.content;
 import java.util.*; public class SharedPreferences {
  private Map<String,Object> data=new java.util.concurrent.ConcurrentHashMap<>(); public Map<String,?> getAll(){return new HashMap<>(data);}
  public String getString(String k,String d){return (String)data.getOrDefault(k,d);} public float getFloat(String k,float d){return (Float)data.getOrDefault(k,d);}
  public boolean getBoolean(String k,boolean d){return data.get(k) instanceof Boolean?(Boolean)data.get(k):d;} public long getLong(String k,long d){return data.get(k) instanceof Long?(Long)data.get(k):d;} public int getInt(String k,int d){return data.get(k) instanceof Integer?(Integer)data.get(k):d;} public boolean contains(String k){return data.containsKey(k);} public Editor edit(){return new Editor();}
  public class Editor { private Map<String,Object> puts=new HashMap<>(); private Set<String> removes=new HashSet<>();
   public Editor putFloat(String k,float v){puts.put(k,v);return this;}
   public Editor putString(String k,String v){puts.put(k,v);return this;}
   public Editor putInt(String k,int v){puts.put(k,v);return this;} public Editor putLong(String k,long v){puts.put(k,v);return this;} public Editor putBoolean(String k,boolean v){puts.put(k,v);return this;}
   public Editor remove(String k){removes.add(k);return this;} public void apply(){for(String k:removes)data.remove(k);data.putAll(puts);}
  }
 }`,
 'android/content/Context.java':`package android.content;
 import android.app.NotificationManager;import java.util.*;
 public class Context { public static int MODE_PRIVATE=0; public NotificationManager manager=new NotificationManager();
  private Map<String,SharedPreferences> prefs=new java.util.concurrent.ConcurrentHashMap<>(); public SharedPreferences getSharedPreferences(String k,int m){return prefs.computeIfAbsent(k,x->new SharedPreferences());}
  public static String CONNECTIVITY_SERVICE="connectivity";
  public Object getSystemService(String s){return null;} public void startForegroundService(Intent i){} public void startService(Intent i){}
  public <T> T getSystemService(Class<T> t){return t.cast(manager);}
  public String getString(int id,Object... values){return String.format(java.util.Locale.ROOT,com.dshremote.app.R.strings[id],values);}
 }`,
 'android/content/Intent.java':`package android.content; import android.net.Uri;import java.util.*;
 public class Intent { public static int FLAG_ACTIVITY_SINGLE_TOP=1,FLAG_ACTIVITY_CLEAR_TOP=2; public Map<String,Object> extras=new HashMap<>();
  public Intent(Context c,Class<?> type){} public Intent setAction(String s){return this;}public Intent setData(Uri u){return this;}
  public Intent putExtra(String k,int v){extras.put(k,v);return this;}
  public Intent setFlags(int f){return this;}public Intent putExtra(String k,String v){extras.put(k,v);return this;}public Intent putExtra(String k,boolean v){extras.put(k,v);return this;}
 }`,
 'android/app/PendingIntent.java':`package android.app; import android.content.*;
 public class PendingIntent {public static int FLAG_UPDATE_CURRENT=1,FLAG_IMMUTABLE=2;public Intent intent;
  public static PendingIntent getActivity(Context c,int id,Intent i,int flags){PendingIntent p=new PendingIntent();p.intent=i;return p;}
 }`,
 'android/app/NotificationChannel.java':`package android.app; public class NotificationChannel {public String id;public int importance;
  public NotificationChannel(String id,String name,int importance){this.id=id;this.importance=importance;}public int getImportance(){return importance;}public void enableVibration(boolean enabled){}public void setDescription(String value){}
 }`,
 'android/app/NotificationManager.java':`package android.app; import java.util.*; import android.service.notification.StatusBarNotification;
 public class NotificationManager {public static int IMPORTANCE_HIGH=4,IMPORTANCE_LOW=2,IMPORTANCE_NONE=0;public void cancel(int id){}public boolean enabled=true,deny=false;public int posts=0;
  public Map<String,Notification> active=new HashMap<>();public Map<String,NotificationChannel> channels=new HashMap<>();
  public StatusBarNotification[] getActiveNotifications(){return active.keySet().stream().map(StatusBarNotification::new).toArray(StatusBarNotification[]::new);}
  public boolean areNotificationsEnabled(){return enabled;}public void createNotificationChannel(NotificationChannel c){channels.putIfAbsent(c.id,c);}
  public NotificationChannel getNotificationChannel(String id){return channels.get(id);}public void cancel(String tag,int id){active.remove(tag);}
  public void notify(String tag,int id,Notification n){if(deny)throw new SecurityException();posts++;active.put(tag,n);}
 }`,
 'android/app/Notification.java':`package android.app; import android.content.Context;
 public class Notification {public static int PRIORITY_HIGH=1;public static String CATEGORY_SERVICE="service",CATEGORY_MESSAGE="msg",CATEGORY_ERROR="err",CATEGORY_STATUS="status";public String category,channel;public int icon;public PendingIntent target;public String title,body;
  public static class BigTextStyle {public BigTextStyle bigText(String t){return this;}}
  public static class Builder {private Notification n=new Notification();public Builder(Context c){}public Builder(Context c,String channel){n.channel=channel;}
   public Builder setColor(int i){return this;}public Builder setCategory(String s){n.category=s;return this;}
   public Builder setSmallIcon(int i){n.icon=i;return this;}public Builder setContentTitle(String s){n.title=s;return this;}public Builder setContentText(String s){n.body=s;return this;}
   public Builder setStyle(BigTextStyle s){return this;}public Builder setContentIntent(PendingIntent i){n.target=i;return this;}
   public Builder setShowWhen(boolean v){return this;}public Builder setOngoing(boolean v){return this;}
   public Builder setAutoCancel(boolean v){return this;}public Builder setOnlyAlertOnce(boolean v){return this;}public Builder setPriority(int i){return this;}
   public Notification build(){return n;}
  }
 }`,
 'org/json/JSONObject.java':`package org.json;import java.util.*;
 public class JSONObject {private Map<String,Object> v=new HashMap<>();public JSONObject put(String k,Object o){v.put(k,o);return this;}
  public JSONObject(){}
  public Iterator<String> keys(){return v.keySet().iterator();}
  private static final Map<String,JSONObject> replies=new java.util.concurrent.ConcurrentHashMap<>();
  public String register(){String key=UUID.randomUUID().toString(); replies.put(key,this);return key;}
  public double optDouble(String k,double d){return v.get(k) instanceof Number?((Number)v.get(k)).doubleValue():d;}
  public boolean optBoolean(String k){return optBoolean(k,false);} public JSONArray getJSONArray(String k){return optJSONArray(k);} public String getString(String k){return optString(k);}
  // Support registered fixture replies and the simple one-field JSON strings below.
  public JSONObject(String s){
   JSONObject reply=replies.remove(s);if(reply!=null){v.putAll(reply.v);return;}
   String[] parts=s.trim().split(String.valueOf((char)34));
   if(parts.length!=5)throw new IllegalArgumentException();
   put(parts[1],parts[3]);
  }
  public JSONObject optJSONObject(String k){return v.get(k) instanceof JSONObject?(JSONObject)v.get(k):null;}
  public JSONArray optJSONArray(String k){return v.get(k) instanceof JSONArray?(JSONArray)v.get(k):null;}
  public Object opt(String k){return v.get(k);} public boolean optBoolean(String k,boolean d){return v.get(k) instanceof Boolean?(Boolean)v.get(k):d;} public int optInt(String k,int d){return v.get(k) instanceof Integer?(Integer)v.get(k):d;} public String optString(String k,String d){return v.get(k) instanceof String?(String)v.get(k):d;} public String optString(String k){return v.get(k) instanceof String?(String)v.get(k):"";}
 }`,
 'com/dshremote/app/R.java':`package com.dshremote.app; public class R {
  public static class drawable {public static int ic_remote_approval=1,ic_remote_question=2,ic_remote_done=3,ic_remote_failure=4,ic_remote_status=5,ic_remote_message=6;}
  public static String[] strings={${strings.map(([,name,value])=>JSON.stringify(value)).join(',')}};
  public static class string {public static int ${strings.map(([,name],i)=>name+'='+i).join(',')};} }`,
 'com/dshremote/app/MainActivity.java':`package com.dshremote.app; public class MainActivity {}`,
 'com/dshremote/app/PendingTest.java':String.raw`package com.dshremote.app;
 import android.content.*;import android.app.*;import org.json.*;
 public class PendingTest {
  static void check(boolean v,String s){if(!v)throw new AssertionError(s);}
  static JSONObject event(String type,String id){return new JSONObject().put("rpcId",id).put("payload",new JSONObject().put("type",type).put("approvalId",id).put("questionRpcId",id).put("sessionId","S"));}
  static int countPrefix(SharedPreferences p,String prefix){int n=0;for(String k:p.getAll().keySet())if(k.startsWith(prefix))n++;return n;}
  static JSONObject mux(String sid,int seq,String type,JSONObject data){
   return new JSONObject().put("payload",new JSONObject().put("type","session/event").put("sessionId",sid)
     .put("event",new JSONObject().put("type",type).put("seq",seq).put("data",data)));
  }
  static JSONObject status(String sid,boolean running){
   return new JSONObject().put("payload",new JSONObject().put("type","host/session-status").put("running",running)
     .put("sessionId",sid).put("title","PRIVATE TITLE /home/private"));
  }
  static void task(Context c,JSONObject frame){TaskNotifications.handle(c,"http://rich","token",frame,true,false);}
  static JSONObject call(String sid,int seq,String id,Object args){
   return mux(sid,seq,"tool/call",new JSONObject().put("name","pwsh").put("callId",id).put("arguments",args));
  }
  static JSONObject output(String sid,int seq,String id,String text){
   return mux(sid,seq,"tool/result",new JSONObject().put("message",new JSONObject().put("toolCallId",id)
     .put("content",new JSONArray().put(new JSONObject().put("type","text").put("text",text)))));
  }
  static Notification only(Context c){
   check(c.manager.active.size()==1,"one notification per cycle");
   return c.manager.active.values().iterator().next();
  }
  static void rich(){
   String args="{\"command\":\"node --test PRIVATE.test.js\"}";
   String pass="ℹ pass 3\nℹ fail 0\n";
   Context c=new Context();
   task(c,status("rich",true));task(c,mux("rich",1,"turn/start",new JSONObject().put("turn",1)));
   task(c,call("rich",2,"a",args));
   task(c,output("rich",3,"a","ℹ pass 1\nℹ fail 1"));
   task(c,call("rich",4,"b",args));
   task(c,output("rich",5,"b",pass));
   task(c,mux("rich",6,"turn/end",new JSONObject().put("turn",1)));
   task(c,mux("rich",7,"workspace/changes",new JSONObject().put("turn",1)));
   task(c,status("rich",false));
   Notification n=only(c);
   check(n.body.contains("复测通过 3 项")&&!n.body.contains("改动"),"latest exact runner evidence and no invented file count");
   check("checks".equals(n.target.intent.extras.get("pending_focus"))&&Integer.valueOf(6).equals(n.target.intent.extras.get("pending_seq")),"exact checks target");
   JSONObject summary=mux("rich",7,"workspace/changes",new JSONObject().put("turn",1).put("summaryUpdate",true).put("total",4));
   task(c,summary);task(c,summary);
   check(c.manager.posts==2&&only(c).body.contains("改动 4 个文件"),"late summary updates once");
   JSONObject file=mux("rich",8,"deliverables/presented",new JSONObject().put("turn",1).put("callId","send")
     .put("files",new JSONArray().put(new JSONObject().put("path","C:\\PRIVATE\\report.md").put("description","PRIVATE"))));
   task(c,file);task(c,file);n=only(c);
   check(c.manager.posts==3&&n.body.contains("已交付 report.md")&&!n.body.contains("PRIVATE"),"delivery basename and no raw command or title");
   check("delivery".equals(n.target.intent.extras.get("pending_focus"))&&Integer.valueOf(8).equals(n.target.intent.extras.get("pending_seq")),"exact delivery");
   check(!c.getSharedPreferences("dsh_remote_task_results",0).getAll().toString().contains("PRIVATE"),"no persisted raw evidence");
   c.manager.active.clear();task(c,mux("rich",9,"workspace/changes",new JSONObject().put("turn",1).put("total",5)));
   check(c.manager.posts==3&&c.manager.active.isEmpty(),"dismissed notification remains dismissed");
   task(c,status("rich",true));task(c,mux("rich",10,"turn/start",new JSONObject().put("turn",2)));
   task(c,mux("rich",11,"workspace/changes",new JSONObject().put("turn",2).put("total",18).put("summaryUpdate",true)));
   task(c,file);task(c,summary);TaskNotifications.handle(c,"http://rich","token",mux("rich",11,"workspace/changes",new JSONObject().put("turn",2).put("total",8)),true,true);
   task(c,status("rich",false));check(only(c).body.equals("点击查看"),"stale and replay data excluded from next cycle");

   Context acl=new Context();
   task(acl,mux("acl",1,"turn/start",new JSONObject().put("turn",1)));
   task(acl,call("acl",2,"a",args));
   task(acl,mux("acl",3,"tool/result",new JSONObject().put("callId","a")
      .put("error",new JSONObject().put("code","SANDBOX_PREPARATION_FAILED").put("message","SetNamedSecurityInfoW grantWrite PRIVATE"))));
   task(acl,status("acl",true));task(acl,status("acl",false));
   n=only(acl);check(n.title.contains("Windows")&&n.body.contains("ACL")&&!n.body.contains("PRIVATE"),"specific Windows permission failure");
   check("failure".equals(n.target.intent.extras.get("pending_focus"))&&Integer.valueOf(3).equals(n.target.intent.extras.get("pending_seq")),"failure event target");

   Context f=new Context();task(f,status("fail",true));
   task(f,call("fail",2,"a",args));task(f,output("fail",3,"a","# pass 1\n# fail 1"));
   task(f,call("fail",4,"b",args));task(f,mux("fail",5,"tool/result",new JSONObject().put("callId","b").put("exitCode",0)));
   task(f,call("fail",6,"c",new JSONObject().put("command","node --test PRIVATE.test.js").put("cwd","D:/elsewhere")));
   task(f,output("fail",7,"c",pass));task(f,status("fail",false));
   check(only(f).title.contains("检查失败"),"exit-only and other cwd retries do not override failure");

   Context recovered=new Context();task(recovered,status("recovered",true));
   task(recovered,call("recovered",2,"a",args));
   task(recovered,mux("recovered",3,"tool/result",new JSONObject().put("callId","a")
      .put("error",new JSONObject().put("code","SANDBOX_PREPARATION_FAILED").put("message","grantWrite failed"))));
   task(recovered,call("recovered",4,"b",args));task(recovered,output("recovered",5,"b",pass));
   task(recovered,status("recovered",false));
   check(only(recovered).body.equals("复测通过 3 项")&&!only(recovered).title.contains("失败"),"runner proof resolves earlier permission failure");

   Context names=new Context();task(names,status("names",true));task(names,call("names",2,"a",args));
   task(names,output("names",3,"a","✔ handles spawn EPERM\n# pass 3\n# fail 0"));task(names,status("names",false));
   check(only(names).body.equals("测试通过 3 项"),"successful case titles are not sandbox diagnostics");
   Context different=new Context();task(different,status("different",true));task(different,call("different",2,"a",args));
   task(different,output("different",3,"a","# pass 3\n# fail 0\n# pass 2\n# fail 0"));task(different,status("different",false));
   check(only(different).body.contains("未确认"),"conflicting summaries cannot certify a count");

   Context p=new Context();
   task(p,mux("p",1,"tool/call",new JSONObject().put("name","edit").put("callId","edit-id")
      .put("arguments",new JSONObject().put("file_path","D:\\PRIVATE\\说明.md"))));
   JSONObject approval=event("approval/requested","p1");
   approval.optJSONObject("payload").put("sessionId","p").put("toolName","edit").put("callId","edit-id");
   PendingNotifications.handle(p,"http://rich","token",approval,true);n=only(p);
   check(n.body.contains("说明.md")&&!n.body.contains("PRIVATE")&&"approval:p1".equals(n.target.intent.extras.get("pending_request")),"approval via exact call and session");
   check(TaskNotifications.approvalName(PendingNotifications.identity("http://rich","other"),approval.optJSONObject("payload")).isEmpty(),"credentials isolate file names");
   check(TaskEvidence.approvalName(new JSONObject().put("arguments",new JSONObject().put("path","/private/.env")),null).isEmpty(),"secret filenames hidden");
   TaskNotifications.clearForIdentity(p,"http://rich","token");
   check(TaskNotifications.approvalName(PendingNotifications.identity("http://rich","token"),approval.optJSONObject("payload")).isEmpty(),"switch forgets pending call names");
  }
  static void readResults(){
   Context c=new Context();
   String owner=PendingNotifications.identity("http://rich","token");
   task(c,status("S",true));task(c,status("S",false));
   task(c,status("T",true));task(c,status("T",false));
   long first=TaskNotifications.nextStamp();
   task(c,status("S",true));task(c,mux("S",17,"turn/end",new JSONObject()));task(c,status("S",false));
   check(c.manager.active.size()==3,"two sessions, three results");
   TaskNotifications.readSession(c,PendingNotifications.identity("http://rich","wrong-token"),"S",first,100);
   check(c.manager.active.size()==3,"wrong credential cannot clear");
   TaskNotifications.readSession(c,owner,"S",first,100);
   check(c.manager.active.size()==2,"later result and unrelated session remain");
   long next=TaskNotifications.nextStamp();
   TaskNotifications.readSession(c,owner,"S",next,16);
   check(c.manager.active.size()==2,"older page cannot clear later turn");
   TaskNotifications.readSession(c,owner,"S",next,17);
   check(only(c).target.intent.extras.get("pending_session").equals("T"),"clear exact session");
   task(c,status("S",false));
   check(c.manager.active.size()==1,"read result is still deduplicated");
   TaskNotifications.readSession(c,owner,"T",next,1);
   check(c.manager.active.isEmpty(),"all read");
   task(c,status("S",true));task(c,status("S",false));
   long beforeError=TaskNotifications.nextStamp();
   task(c,mux("S",19,"agent/error",new JSONObject()));
   TaskNotifications.readSession(c,owner,"S",beforeError,20);
   check(only(c).icon==R.drawable.ic_remote_failure,"late failure survives earlier read");
   PollBatch.Messages messages=new PollBatch.Messages();
   messages.add(mux("S",15,"assistant/message",new JSONObject()));
   messages.add(mux("S",20,"assistant/message",new JSONObject()));
   messages.add(mux("T",2,"assistant/message",new JSONObject()));
   messages.add(mux("S",21,"turn/end",new JSONObject()));
   check(messages.count==3&&messages.read("S",18)&&messages.count==2,"read only the displayed messages");
   check(!messages.read("S",18)&&messages.read("T",2)&&messages.count==1,"do not count twice");
   check(messages.read("S",20)&&messages.count==0,"summary cleared on last read");
  }
  public static void main(String[] args) throws Exception {
   readResults();
   rich();
   String[] types={"approval","question","turn","goal","error"};
   int[] icons={R.drawable.ic_remote_approval,R.drawable.ic_remote_question,R.drawable.ic_remote_done,R.drawable.ic_remote_done,R.drawable.ic_remote_failure};
   for(int i=0;i<types.length;i++){
    Context test=new Context();
    check(TaskNotifications.test(test,"","",types[i]),"local test "+types[i]);
    Notification note=only(test);
    check(note.icon==icons[i]&&note.channel.equals(i<2?PendingNotifications.CHANNEL:TaskNotifications.CHANNEL),"correct channel and icon "+types[i]);
    check(!note.target.intent.extras.containsKey("pending_request")||"".equals(note.target.intent.extras.get("pending_session")),"test cannot open a real request");
    test.manager.channels.get(note.channel).importance=NotificationManager.IMPORTANCE_NONE;
    check(!TaskNotifications.test(test,"","",types[i]),"disabled channel "+types[i]);
   }
   Context c=new Context();JSONObject q=event("question/requested","Q");
   PendingNotifications.handle(c,"http://host/","token",q,false);check(c.manager.posts==0,"disabled");
   c.manager.enabled=false;PendingNotifications.handle(c,"http://host","token",q,true);c.manager.enabled=true;
   PendingNotifications.handle(c,"http://host/","token",q,true);check(c.manager.posts==1,"enabled after denied");
   PendingNotifications.handle(c,"http://host","token",q,true);check(c.manager.posts==1,"foreground and poll replay");
   Notification n=c.manager.active.values().iterator().next();check(n.icon==R.drawable.ic_remote_question,"question icon");check(n.target.intent.extras.get("pending_session").equals("S"),"session route");check("question:Q".equals(n.target.intent.extras.get("pending_request")),"question request route");check(!n.target.intent.extras.containsValue("token"),"no token in Intent");
   PendingNotifications.handle(c,"http://host","other-token",q,true);check(c.manager.posts==2,"credential isolation");
   PendingNotifications.handle(c,"http://other","token",q,true);check(c.manager.posts==3,"host isolation");
   PendingNotifications.handle(c,"http://host","token",event("question/resolved","Q"),false);check(c.manager.active.size()==2,"resolved clears only owner");
   PendingNotifications.handle(c,"http://host","token",q,true);check(c.manager.posts==3,"resolved tombstone");
   PendingNotifications.handle(c,"http://host","token",event("question/resolved","early"),false);
   PendingNotifications.handle(c,"http://host","token",event("question/requested","early"),true);check(c.manager.posts==3,"resolution before replay");
   c.manager.deny=true;PendingNotifications.handle(c,"http://host","token",event("approval/requested","A"),true);c.manager.deny=false;
   PendingNotifications.handle(c,"http://host","token",event("approval/requested","A"),true);check(c.manager.posts==4,"retry failed post");
    Notification approval=c.manager.active.get(PendingNotifications.identity("http://host","token")+":a:A");check(approval!=null&&approval.icon==R.drawable.ic_remote_approval,"approval notification active");check("approval:A".equals(approval.target.intent.extras.get("pending_request")),"approval request route");
   PendingNotifications.clear(c);check(c.manager.active.isEmpty(),"disable clears notifications");
   for(int i=0;i<1100;i++)PendingNotifications.handle(c,"http://host","token",event("question/resolved","old"+i),false);
   check(c.getSharedPreferences("dsh_remote_attention",0).getAll().size()<=1025,"bounded tombstones");

   Context tasks=new Context();
   JSONObject start=new JSONObject().put("payload",new JSONObject().put("type","host/session-status").put("sessionId","S").put("running",true));
   JSONObject end=new JSONObject().put("payload",new JSONObject().put("type","host/session-status").put("sessionId","S").put("running",false));
   TaskNotifications.handle(tasks,"http://host","token",end,true,false);check(tasks.manager.posts==0,"initial idle is not completion");
   TaskNotifications.handle(tasks,"http://host","token",start,true,false);
   tasks.manager.deny=true;TaskNotifications.handle(tasks,"http://host","token",end,true,false);check(tasks.manager.posts==0,"denied task post");
   tasks.manager.deny=false;TaskNotifications.handle(tasks,"http://host","token",end,true,false);check(tasks.manager.posts==1,"retry denied task post");
   TaskNotifications.handle(tasks,"http://host","token",end,true,false);check(tasks.manager.posts==1,"duplicate terminal");
   check(tasks.manager.channels.get(TaskNotifications.CHANNEL).importance==NotificationManager.IMPORTANCE_HIGH,"audible result channel");
   Notification task=tasks.manager.active.values().iterator().next();check(task.target.intent.extras.get("pending_session").equals("S"),"task session route");check(Boolean.TRUE.equals(task.target.intent.extras.get("pending_task")),"task session-only marker");check(!task.target.intent.extras.containsValue("token"),"no task token in Intent");
   TaskNotifications.handle(tasks,"http://host","token",event("host/agent-error","error"),true,false);check(task.icon==R.drawable.ic_remote_done&&only(tasks).icon==R.drawable.ic_remote_failure,"failure updates the icon of the same turn");
   TaskNotifications.handle(tasks,"http://host","token",start,true,false);TaskNotifications.handle(tasks,"http://host","token",end,true,false);check(tasks.manager.active.size()==2,"next turn separate");
   TaskNotifications.handle(tasks,"http://host","token",event("goal/cleared","clear"),true,false);check(tasks.manager.active.size()==2,"clearing a goal is not completion");
   JSONObject otherStart=new JSONObject().put("payload",new JSONObject().put("type","host/session-status").put("sessionId","Other").put("running",true));
   JSONObject otherEnd=new JSONObject().put("payload",new JSONObject().put("type","host/session-status").put("sessionId","Other").put("running",false));
   TaskNotifications.handle(tasks,"http://host","token",otherStart,true,true);TaskNotifications.handle(tasks,"http://host","token",otherEnd,true,true);check(tasks.manager.active.size()==2,"historical replay stays silent");
   TaskNotifications.handle(tasks,"http://host","token",otherStart,true,false);TaskNotifications.handle(tasks,"http://host","token",otherEnd,true,false);check(tasks.manager.active.size()==3,"different session does not overwrite");
   TaskReminderPolicy policy=new TaskReminderPolicy();policy.accept("host/session-status",true,false);int outcome=policy.accept("goal/completed",null,false);check(outcome==TaskReminderPolicy.GOAL,"goal outcome");policy.delivered(outcome);
   policy.accept("host/session-status",true,false);check(policy.run==1,"goal keeps the enclosing turn active");check(policy.accept("host/session-status",false,false)==TaskReminderPolicy.NONE,"goal and turn share a single reminder");
   Context race=new Context();
   JSONObject muxStart=new JSONObject().put("payload",new JSONObject().put("sessionId","S").put("event",new JSONObject().put("type","turn/start")));
   JSONObject muxEnd=new JSONObject().put("payload",new JSONObject().put("sessionId","S").put("event",new JSONObject().put("type","turn/end")));
   TaskNotifications.handle(race,"http://host","token",muxStart,true,false);TaskNotifications.handle(race,"http://host","token",muxEnd,true,false);
   check(race.manager.posts==0,"session stream cannot invent a host cycle");
   JSONObject hostStart=new JSONObject().put("remoteEventId","host-start-1").put("payload",start.optJSONObject("payload"));
   JSONObject hostEnd=new JSONObject().put("remoteEventId","host-end-1").put("payload",end.optJSONObject("payload"));
   TaskNotifications.handle(race,"http://host","token",hostStart,true,false);TaskNotifications.handle(race,"http://host","token",hostEnd,true,false);
   check(race.manager.posts==1&&race.manager.active.size()==1,"delayed host after mux is one notification");
   TaskNotifications.handle(race,"http://host","token",muxStart,true,false);TaskNotifications.handle(race,"http://host","token",muxEnd,true,false);
   TaskNotifications.handle(race,"http://host","token",hostStart,true,false);TaskNotifications.handle(race,"http://host","token",hostEnd,true,false);
   check(race.manager.posts==1,"late session events and WS-poll duplicates do not reopen a turn");
   hostStart=new JSONObject().put("remoteEventId","host-start-2").put("payload",start.optJSONObject("payload"));
   hostEnd=new JSONObject().put("remoteEventId","host-end-2").put("payload",end.optJSONObject("payload"));
   TaskNotifications.handle(race,"http://host","token",hostStart,true,false);TaskNotifications.handle(race,"http://host","token",hostEnd,true,false);
   check(race.manager.posts==2&&race.manager.active.size()==2,"a real next host cycle is still notified without a time debounce");
   TaskReminderPolicy migrated=new TaskReminderPolicy();migrated.run=7;migrated.posted=TaskReminderPolicy.TURN;
   migrated.accept("host/session-status",true,false);check(migrated.run==7,"adopt legacy session-counted cycle");check(migrated.accept("host/session-status",false,false)==0,"migration does not re-alert");
   migrated.accept("host/session-status",true,false);check(migrated.run==8,"next cycle after migration");
   Context batch=new Context();
   PendingNotifications.handleBatch(batch,"http://host","token",new JSONArray().put(event("approval/requested","done")).put(event("approval/resolved","done")),true);
   check(batch.manager.posts==0&&batch.manager.active.isEmpty(),"resolved-in-batch approvals never post");
   PendingNotifications.handleBatch(batch,"http://host","token",new JSONArray().put(event("question/resolved","done-q")).put(event("question/requested","done-q")).put(event("question/requested","open-q")),true);
   check(batch.manager.posts==1&&batch.manager.active.size()==1,"batch only posts still-open questions, independent of order");
   Context denied=new Context();denied.manager.deny=true;
   check(!TaskNotifications.test(denied,"http://host","token","approval")&&denied.manager.posts==0,"approval test reports system rejection");
   denied.manager.deny=false;check(TaskNotifications.test(denied,"http://host","token","approval")&&denied.manager.posts==1,"approval test reports actual post");
   Context retryTask=new Context();
   TaskNotifications.handle(retryTask,"http://host","token",hostStart,true,false);retryTask.manager.deny=true;
   TaskNotifications.handle(retryTask,"http://host","token",hostEnd,true,false);retryTask.manager.deny=false;
   TaskNotifications.handle(retryTask,"http://host","token",hostEnd,true,false);check(retryTask.manager.posts==1,"event receipt is not consumed on denied task post");

   // --- incremental pending replay (gateway pending=1) ---
   Context poll=new Context();
   JSONArray open=PollBatch.pendingRequests(new JSONArray()
       .put(event("approval/requested","P1"))
       .put(event("question/requested","P2"))
       .put(event("question/resolved","P3"))
       .put(event("approval/requested","P1")));
   check(open.length()==2,"pending filter keeps open requests once and drops resolutions");
   JSONArray round=PollBatch.merge(null,new JSONArray(),open,7);
   check(round.length()==2,"incremental merge appends the pending replay");
   PendingNotifications.handleBatch(poll,"http://host","token",round,true);
   check(poll.manager.posts==2,"two pending requests notify once");
   PendingNotifications.handleBatch(poll,"http://host","token",PollBatch.merge(null,new JSONArray(),open,7),true);
   check(poll.manager.posts==2,"same pending replay in a later round is not repeated");
   JSONArray recovered=PollBatch.pendingRequests(new JSONArray().put(event("question/requested","P4")));
   PendingNotifications.handleBatch(poll,"http://host","token",PollBatch.merge(null,new JSONArray(),recovered,7),false);
   check(poll.manager.posts==2,"disabled attention switch suppresses pending reminders");
   PendingNotifications.handleBatch(poll,"http://host","token",PollBatch.merge(null,new JSONArray(),recovered,7),true);
   check(poll.manager.posts==3,"a missed pending request is recovered on a later round");
   Context closed=new Context();
   PendingNotifications.handleBatch(closed,"http://host","token",PollBatch.merge(null,new JSONArray(),
       PollBatch.pendingRequests(new JSONArray().put(event("approval/requested","P5"))),7),false);
   PendingNotifications.handleBatch(closed,"http://host","token",new JSONArray()
       .put(event("approval/requested","P5")).put(event("approval/resolved","P5")),true);
   check(closed.manager.posts==0&&closed.manager.active.isEmpty(),"resolution in the batch wins over a request");
   PendingNotifications.handleBatch(closed,"http://host","token",PollBatch.merge(null,new JSONArray(),
       PollBatch.pendingRequests(new JSONArray().put(event("approval/requested","P5"))),7),true);
   check(closed.manager.posts==0,"a stale pending replay cannot resurrect a resolved request");

   // --- cursor and pure policy ---
   check(PollBatch.shouldReset(true,false,9,0,"",""),"explicit reset");
   check(PollBatch.shouldReset(false,true,9,0,"",""),"truncated buffer resets");
   check(PollBatch.shouldReset(false,false,3,5,"",""),"cursor regression resets");
   check(PollBatch.shouldReset(false,false,9,5,"e1","e2"),"epoch change resets");
   check(!PollBatch.shouldReset(false,false,9,5,"e2","e2"),"same epoch stays incremental");
   check(PollBatch.effectiveSince(true,7)==0&&PollBatch.effectiveSince(false,7)==7,"effective cursor");
   check(!PollBatch.isSeed(true,false)&&PollBatch.isSeed(true,true)&&PollBatch.isSeed(false,false),"seed decisions");
   check(!PollBatch.isNewEvent(5,5)&&PollBatch.isNewEvent(6,5),"new event cursor");
   check(PollBatch.merge(new JSONArray().put(event("session/subscribed","b")),
       new JSONArray().put(new JSONObject().put("seq",3).put("event",event("session/event","e"))),
       new JSONArray().put(event("approval/requested","P")),2).length()==3,"merge keeps all three sources");
   check(PollBatch.merge(null,new JSONArray().put(new JSONObject().put("seq",2).put("event",event("session/event","old"))),null,2).length()==0,"cursor filters old events");
   check(PollBatch.isAssistantMessage(new JSONObject().put("payload",new JSONObject().put("type","assistant/message"))),"assistant detection");
   check(!PollBatch.identityChanged("http://host/","token","http://host","token"),"trailing slash is same identity");
   check(PollBatch.identityChanged("http://host","token","http://host","other"),"credential change detected");
   check(PollBatch.identityChanged("http://host","token","http://other","token"),"host change detected");
   // The background message summary is keyed by this hash; a trailing slash must
   // not orphan it, while host or credential changes must.
   check(PendingNotifications.identity("http://host/","token").equals(PendingNotifications.identity("http://host","token")),"summary owner ignores trailing slash");
   check(!PendingNotifications.identity("http://host","token").equals(PendingNotifications.identity("http://host","other")),"summary owner separates credentials");
   check(!PendingNotifications.identity("http://host","token").equals(PendingNotifications.identity("http://other","token")),"summary owner separates hosts");

   // --- host/credential switch clears the old identity only, keeps tombstones ---
   Context ids=new Context();
   JSONObject startA=new JSONObject().put("payload",new JSONObject().put("type","host/session-status").put("sessionId","SA").put("running",true));
   JSONObject endA=new JSONObject().put("payload",new JSONObject().put("type","host/session-status").put("sessionId","SA").put("running",false));
   JSONObject startB=new JSONObject().put("payload",new JSONObject().put("type","host/session-status").put("sessionId","SB").put("running",true));
   JSONObject endB=new JSONObject().put("payload",new JSONObject().put("type","host/session-status").put("sessionId","SB").put("running",false));
   TaskNotifications.handle(ids,"http://a","ta",startA,true,false);
   TaskNotifications.handle(ids,"http://a","ta",endA,true,false);
   TaskNotifications.handle(ids,"http://b","tb",startB,true,false);
   TaskNotifications.handle(ids,"http://b","tb",endB,true,false);
   check(ids.manager.posts==2,"each host notifies its own task result");
   PendingNotifications.handle(ids,"http://a","ta",event("approval/requested","KeepA"),true);
   PendingNotifications.handle(ids,"http://b","tb",event("approval/requested","KeepB"),true);
   check(ids.manager.active.size()==4,"both identities have active notifications");
   String hostA=PendingNotifications.identity("http://a","ta"),hostB=PendingNotifications.identity("http://b","tb");
   SharedPreferences taskPrefs=ids.getSharedPreferences("dsh_remote_task_results",0);
   SharedPreferences attentionPrefs=ids.getSharedPreferences("dsh_remote_attention",0);
   check(countPrefix(taskPrefs,"run:"+hostA+":")==1&&countPrefix(taskPrefs,"run:"+hostB+":")==1,"task state is host scoped");
   check(countPrefix(taskPrefs,"posted-notification:result:"+hostA+":")==1,"posted task tag tracked per host");
   int beforeSwitch=ids.manager.posts;
   PendingNotifications.clearForIdentity(ids,"http://a/","ta");
   TaskNotifications.clearForIdentity(ids,"http://a/","ta");
   check(ids.manager.active.size()==2,"old identity notifications canceled and new identity kept");
   check(countPrefix(taskPrefs,"run:"+hostA+":")==0&&countPrefix(taskPrefs,"running:"+hostA+":")==0
       &&countPrefix(taskPrefs,"posted:"+hostA+":")==0&&countPrefix(taskPrefs,"host:"+hostA+":")==0
       &&countPrefix(taskPrefs,"time:"+hostA+":")==0,"old identity task state cleared");
   check(countPrefix(taskPrefs,"run:"+hostB+":")==1,"other identity task state kept");
   check(countPrefix(taskPrefs,"posted-notification:result:"+hostA+":")==0,"old identity notification tracking cleared");
   check(countPrefix(attentionPrefs,"active:"+hostA+":")==0&&countPrefix(attentionPrefs,"active:"+hostB+":")==1,"attention ownership kept per identity");
   check(attentionPrefs.contains("seen:"+hostA+":a:KeepA")&&attentionPrefs.contains("seen:"+hostB+":a:KeepB"),"seen tombstones kept");
   PendingNotifications.handle(ids,"http://a","ta",event("approval/requested","KeepA"),true);
   check(ids.manager.posts==beforeSwitch,"old identity cannot re-notify an already seen request");
   System.out.println("policy checks passed");
  }
 }`
 }
 for(const [name,text] of Object.entries(sources)){const file=path.join(dir,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text)}
 const actual=path.join(dir,'com/dshremote/app/PendingNotifications.java');fs.copyFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/PendingNotifications.java'),actual)
 const taskSources=['TaskReminderPolicy.java','TaskNotifications.java','PollBatch.java','TaskEvidence.java','PollHosts.java','PollStore.java','PairedRoute.java','RemotePollService.java','RelayPairCapacity.java'].map(name=>path.join(dir,'com/dshremote/app',name))
 for(const file of taskSources)fs.copyFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app',path.basename(file)),file)
 const build=spawnSync('javac',['-encoding','UTF-8','-d',dir,...Object.keys(sources).map(name=>path.join(dir,name)),actual,...taskSources],{encoding:'utf8',windowsHide:true})
 assert.equal(build.status,0,build.stderr)
 const strict=spawnSync('javac',['-encoding','UTF-8','-Xlint:all','-Werror','-cp',dir,'-d',path.join(dir,'strict'),actual,...taskSources],{encoding:'utf8',windowsHide:true})
 assert.equal(strict.status,0,strict.stderr)
 const run=spawnSync('java',['-cp',dir,'com.dshremote.app.PendingTest'],{encoding:'utf8',windowsHide:true});assert.equal(run.status,0,run.stderr);assert.match(run.stdout,/policy checks passed/)
 const multi=spawnSync('java',['-cp',dir,'com.dshremote.app.MultiPollTest'],{encoding:'utf8',windowsHide:true,timeout:20000})
 assert.equal(multi.status,0,multi.stderr||multi.error?.message)
 assert.match(multi.stdout,/multi-host polling passed/)
 // Fresh services in a warmed JVM, with an in-memory HTTP transport.
 const populations=[9,16,48]
 const sample=spawnSync('java',['-cp',dir,'com.dshremote.app.PollCapacityTest',...populations.map(String)],{encoding:'utf8',windowsHide:true,timeout:30000})
 assert.equal(sample.status,0,sample.stderr||sample.error?.message)
 const lines=sample.stdout.trim().split(/\r?\n/)
 assert.equal(lines.length,populations.length)
 populations.forEach((hosts,i)=>{
  assert.ok(lines[i].startsWith(`hosts=${hosts} channels=${2*hosts} peak=16 `),sample.stdout)
  t.diagnostic(lines[i])
 })
 const activity=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/MainActivity.java'),'utf8')
 assert.match(activity,/getStringExtra\("pending_request"\)/,'notification entry reads the exact request')
 assert.match(activity,/value\.put\("request",/,'notification entry forwards the exact request')
 assert.match(activity,/value\.put\("requestOverflow", true\)/,'an overlong request degrades to a marker')
 assert.match(activity,/getBooleanExtra\("pending_task", false\)/,'notification entry reads the task marker')
 assert.match(activity,/value\.put\("task", true\)/,'notification entry forwards the task marker')
 assert.match(activity,/value\.put\("eventSeq", seq\)/)
 assert.match(activity,/value\.put\("focus", focus\)/)
})
