'use strict'

// Fake Android scheduling and HTTP only. The service, proof verifier, cursor
// storage and reminder policies run from their production sources on a JVM.
module.exports = {
 'android/app/Service.java':`package android.app;
 import android.content.*;import android.os.IBinder;
 public class Service extends Context {
  public static final int START_STICKY=1,START_NOT_STICKY=2;
  public void onCreate(){} public void onDestroy(){} public int onStartCommand(Intent i,int f,int id){return 0;}
  public void onTimeout(int id,int type){} public IBinder onBind(Intent i){return null;}
  public void startForeground(int id,Notification n,int... types){} public void stopForeground(boolean remove){} public void stopSelf(){}
 }`,
 'android/content/pm/ServiceInfo.java':`package android.content.pm;public class ServiceInfo {public static final int FOREGROUND_SERVICE_TYPE_DATA_SYNC=1;}`,
 'android/util/Log.java':`package android.util;public class Log {public static int w(String key,String text){return 0;}}`,
 'android/net/Network.java':`package android.net;public class Network {}`,
 'android/net/ConnectivityManager.java':`package android.net;
 public class ConnectivityManager {
  public static class NetworkCallback {public void onAvailable(Network n){}}
  public void registerDefaultNetworkCallback(NetworkCallback cb){}public void unregisterNetworkCallback(NetworkCallback cb){}
 }`,
 'android/os/IBinder.java':`package android.os;public interface IBinder {}`,
 'android/os/SystemClock.java':`package android.os;public class SystemClock {public static long elapsedRealtime(){return System.currentTimeMillis();}}`,
 'android/os/HandlerThread.java':`package android.os;
 public class HandlerThread {public HandlerThread(String name){}public void start(){}public Object getLooper(){return null;}public void quitSafely(){}}
 `,
 'android/os/Handler.java':`package android.os;
 public class Handler {
  public Handler(Object looper){}public void post(Runnable r){r.run();}public void removeCallbacks(Runnable r){}
  // Run immediate route changes, leave periodic retries pending.
  public void postDelayed(Runnable r,long delay){if(delay<1000)r.run();}
 }`,
 'org/json/JSONArray.java':`package org.json;import java.util.*;
 public class JSONArray {
  private final List<Object> rows=new ArrayList<>();
  public JSONArray(){} public JSONArray(String s){if(!s.equals("[]"))throw new IllegalArgumentException();}
  public JSONArray put(Object o){rows.add(o);return this;}
  public int length(){return rows.size();}
  public JSONObject optJSONObject(int i){return i>=0&&i<rows.size()&&rows.get(i) instanceof JSONObject?(JSONObject)rows.get(i):null;}
  public String getString(int i){return (String)rows.get(i);}
  @Override public String toString(){return rows.toString();}
 }`,
 'com/dshremote/app/LanPairCrypto.java':`package com.dshremote.app;
 class LanPairCrypto {
  static String hex(byte[] raw){StringBuilder out=new StringBuilder();for(byte b:raw)out.append(String.format("%02x",b&255));return out.toString();}
 }`,
 'com/dshremote/app/E2eeBridge.java':`package com.dshremote.app;
 import android.content.Context;
 import java.io.*;import java.net.*;import java.util.concurrent.*;
 import java.util.concurrent.atomic.AtomicInteger;
 import javax.crypto.Mac;import javax.crypto.spec.SecretKeySpec;
 import java.nio.charset.StandardCharsets;import org.json.*;
 import static com.dshremote.app.MultiPollTest.*;
 import static com.dshremote.app.PendingTest.*;

 class E2eeBridge {
  static final E2eeBridge INSTANCE=new E2eeBridge();
  static PollCapacityTest capacity;
  static final CountDownLatch blocked=new CountDownLatch(1),releaseSlow=new CountDownLatch(1),finished=new CountDownLatch(1);
  static final CountDownLatch refresh=new CountDownLatch(2);
  static final AtomicInteger requests=new AtomicInteger(),invalid=new AtomicInteger(),staleProbes=new AtomicInteger();
  static E2eeBridge get(Context context){return INSTANCE;}
  String info(String base){
   return new JSONObject().put("configured",true).put("encrypted",!base.equals("https://plain")).put("fingerprint",PIN).register();
  }
  static void release(HttpURLConnection conn){
   if(capacity!=null&&conn.getURL().getQuery().contains("kind="))capacity.completed.countDown();
   if(conn.getURL().getHost().equals("slow")&&conn.getURL().getQuery().contains("kind=mux"))finished.countDown();
  }
  static String sign(String token,JSONArray fields)throws Exception{
   Mac mac=Mac.getInstance("HmacSHA256");
   mac.init(new SecretKeySpec(token.getBytes(StandardCharsets.UTF_8),"HmacSHA256"));
   return LanPairCrypto.hex(mac.doFinal(fields.toString().getBytes(StandardCharsets.UTF_8)));
  }
  static HttpURLConnection open(Context context,String address)throws Exception{
   return new HttpURLConnection(new URL(address)){
    public void connect(){}public void disconnect(){}public boolean usingProxy(){return false;}
    final String host=url.getHost(),query=url.getQuery();
    final boolean probe=query.equals("probe=addresses"),mux=query.contains("kind=mux");
    final String id=capacity!=null?host.substring(1):host.equals("laptop")?B:host.equals("slow")?C:A;
    final String token="fixture-"+id;
    String reply;
    public int getResponseCode(){
     try{
      String auth=getRequestProperty("Authorization");
      if(probe){
       String nonce=auth.substring("DSH-Addresses ".length(),auth.indexOf('.'));
       String signature=sign(token,new JSONArray().put("dsh-addresses-v1").put("request").put(nonce));
       if(!auth.equals("DSH-Addresses "+nonce+"."+signature))throw new IllegalStateException();
       // This address signs the nonce, but now belongs to a different ID.
       if(host.equals("stale"))staleProbes.incrementAndGet();
       JSONArray result=new JSONArray().put(host.equals("stale")?B:id).put("desktop").put("").put("").put("");
       JSONArray fields=new JSONArray().put("dsh-addresses-v1").put("reply").put(nonce).put(result);
       reply=new JSONObject().put("result",result).put("proof",sign(token,fields)).register();
       return 200;
      }
      if(host.equals("stale")||host.equals("badpin")||!auth.equals("Bearer "+token)
          ||!"test-phone".equals(getRequestProperty("X-Dsh-Remote-Client-Id"))
          ||getInstanceFollowRedirects()||!query.contains("pending=1"))throw new IllegalStateException();
      requests.incrementAndGet();
      if(capacity!=null){
       reply=capacity.respond(id,mux,query);
       return 200;
      }
      if(id.equals(B)&&!query.contains("since=0&")){
       if(!query.contains("since="+(mux?41:40)+"&")||!query.contains("epoch=epoch-"+B))throw new IllegalStateException();
       refresh.countDown();
      }
      if(host.equals("slow")&&mux){blocked.countDown();if(!releaseSlow.await(10,TimeUnit.SECONDS))throw new IllegalStateException();}
      int seq=(id.equals(A)?20:id.equals(B)?40:60)+(mux?1:0);
      JSONArray events=new JSONArray(),pending=new JSONArray();
      if(mux){
       events.put(new JSONObject().put("seq",seq).put("event",mux("S",seq,"assistant/message",new JSONObject())));
       if(id.equals(B))events.put(new JSONObject().put("seq",seq).put("event",mux("T",seq,"assistant/message",new JSONObject())));
       pending.put(event("approval/requested","same-id"));
      }
      reply=new JSONObject().put("events",events).put("pending",pending).put("epoch","epoch-"+id).put("latestSeq",seq).register();
      return 200;
     }catch(Exception ex){invalid.incrementAndGet();return 500;}
    }
    public InputStream getInputStream(){return new ByteArrayInputStream(reply.getBytes(StandardCharsets.UTF_8));}
   };
  }
 }`,
 'com/dshremote/app/PollCapacityTest.java':`package com.dshremote.app;
 import android.content.SharedPreferences;
 import android.app.Service;
 import java.util.*;
 import java.util.concurrent.*;
 import java.util.concurrent.atomic.AtomicInteger;
 import org.json.*;
 import static com.dshremote.app.MultiPollTest.*;
 import static com.dshremote.app.PendingTest.check;

 public class PollCapacityTest {
  final int count;
  final CountDownLatch firstWave=new CountDownLatch(16),completed;
  final AtomicInteger active=new AtomicInteger(),peak=new AtomicInteger();
  final Map<String,Long> first=new ConcurrentHashMap<>();
  long start;
  PollCapacityTest(int hosts){count=hosts;completed=new CountDownLatch(2*hosts);}
  static String pairing(int index){return String.format(Locale.ROOT,"%032x",index+1);}
  static String base(String id){return "https://h"+id;}
  String respond(String id,boolean mux,String query)throws Exception{
   if(!query.contains("&wait="+RemotePollService.waitMillis(count)+"&")||!query.contains("&since=0&"))
    throw new IllegalStateException("wrong initial poll parameters");
   peak.accumulateAndGet(active.incrementAndGet(),Math::max);
   try{
    // Hold the first wave until every worker has a request. No assertion on wall time.
    firstWave.countDown();
    if(!firstWave.await(5,TimeUnit.SECONDS))throw new IllegalStateException("worker starvation");
    Thread.sleep(25);
    String reply=new JSONObject().put("epoch","epoch-"+id).put("latestSeq",mux?2:1)
      .put("events",new JSONArray()).put("pending",new JSONArray()).register();
    first.merge(id,System.nanoTime()-start,Math::min);
    return reply;
   }finally{active.decrementAndGet();}
  }
  void run()throws Exception{
   E2eeBridge.requests.set(0);
   JSONObject[] rows=new JSONObject[count];
   for(int i=0;i<count;i++)rows[i]=row("Host "+i,pairing(i),route(base(pairing(i)),""));
   RemotePollService service=new RemotePollService();
   SharedPreferences prefs=service.getSharedPreferences("dsh_remote_bg",0);
   PollStore.replace(service,prefs,prefs.edit(),config(pairing(0),base(pairing(0)),rows),true);
   PollHosts targets=PollStore.read(prefs);
   check(targets.hosts.size()==count,"all hosts registered");
   service.onCreate();
   try{
    start=System.nanoTime();
    check(service.onStartCommand(null,0,1)==Service.START_STICKY,"capacity receiver started");
    check(completed.await(12,TimeUnit.SECONDS),"missing channels: "+completed.getCount());
    check(E2eeBridge.invalid.get()==0&&E2eeBridge.requests.get()==2*count,"one valid poll per channel");
    check(peak.get()==16&&first.size()==count,"peak="+peak+" responding hosts="+first.size());
    for(PollHosts.Host host:targets.hosts.values()){
     String prefix=host.prefix,epoch="epoch-"+host.owner.pairingId;
     check(prefs.getInt(prefix+"seq_mux",0)==2&&prefs.getInt(prefix+"seq_host",0)==1
       &&epoch.equals(prefs.getString(prefix+"epoch_mux",""))&&epoch.equals(prefs.getString(prefix+"epoch_host","")),
       "each host commits both cursors and its own epoch");
    }
    long[] ms=first.values().stream().mapToLong(TimeUnit.NANOSECONDS::toMillis).sorted().toArray();
    System.out.printf("hosts=%d channels=%d peak=%d waitMs=%d firstReplyMs[min/p50/p95/max]=%d/%d/%d/%d%n",
      count,E2eeBridge.requests.get(),peak.get(),RemotePollService.waitMillis(count),
      ms[0],ms[(count-1)/2],ms[(95*count-1)/100],ms[count-1]);
   }finally{service.onDestroy();}
  }
  public static void main(String[] args)throws Exception{
   // Initialize the JVM's random and signing providers outside the scheduling sample.
   new java.security.SecureRandom().nextBytes(new byte[16]);
   E2eeBridge.sign("fixture",new JSONArray());
   UUID.randomUUID();
   for(String arg:args){
    E2eeBridge.capacity=new PollCapacityTest(Integer.parseInt(arg));
    E2eeBridge.capacity.run();
   }
  }
 }`,
 'com/dshremote/app/MultiPollTest.java':`package com.dshremote.app;
 import android.content.*;import android.app.*;import java.util.*;import org.json.*;
 import java.util.concurrent.TimeUnit;
 import static com.dshremote.app.PendingTest.*;

 public class MultiPollTest {
  static final String A="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",B="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",C="cccccccccccccccccccccccccccccccc";
  static final String PIN=A+B;
  static JSONObject route(String base,String pin){return new JSONObject().put("base",base).put("pairingPin",pin);}
  static JSONObject row(String name,String id,JSONObject... routes){
   JSONArray entries=new JSONArray();for(JSONObject r:routes)entries.put(r);
   return new JSONObject().put("name",name).put("pairingId",id).put("token","fixture-"+id).put("routes",entries);
  }
  static JSONObject config(String current,String base,JSONObject... hosts){
   JSONArray rows=new JSONArray();for(JSONObject h:hosts)rows.put(h);
   return new JSONObject().put("clientId","test-phone").put("base",base).put("pairingId",current)
      .put("token","fixture-"+current).put("hosts",rows);
  }
  static void verify(PendingNotifications.Owner owner,Notification notice,boolean multi){
   check(notice!=null&&notice.title.startsWith(owner.name+" · "),"host in title");
   Map<String,Object> extras=notice.target.intent.extras;
   check(owner.base.equals(extras.get("pending_base"))&&owner.pairingId.equals(extras.get("pending_pairing_id"))
     &&PendingNotifications.identity(owner.base,owner.token).equals(extras.get("pending_identity"))
     &&!extras.containsValue(owner.token),"exact receiving route, pairing and credential fingerprint, no secrets");
   check(multi?Boolean.TRUE.equals(extras.get("pending_host_only")):"S".equals(extras.get("pending_session")),"correct navigation scope");
  }
  static void labels(){
   String base="https://desk",token="fixture-"+A;
   String label="同名",wide="🙂".repeat(32);
   JSONObject active=row(label,A,route(base,""),route("https://elsewhere",""));
   JSONObject other=row(label+"\\u202e\\u200b\\n",B,route("https://other",""));
   JSONObject stale=row("Old private label",A,route(base,"")).put("token","stale");
   PollHosts hosts=new PollHosts(base,token,A,"","",new JSONArray().put(stale).put(other).put(active));
   PendingNotifications.Owner owner=hosts.find(base,token);
   check(hosts.hosts.size()==2&&owner!=null&&owner.key.equals(hosts.active)&&hosts.find(base,"stale")==null,
     "only the selected grant for a physical host is polled");
   check(owner.name.equals(label)&&hosts.find("https://other","fixture-"+B).name.equals(label+" (2)"),
     "same sanitized labels keep stable suffixes independent of focus");
   check(hosts.find("https://elsewhere",token).name.equals(label),"all routes share the label");
   String full="🙂".repeat(26)+" (121)";
   check(PollHosts.displayName(full).equals(full)&&PollHosts.displayName(123).isEmpty(),"full JS suffix and only strings");
   check(PollHosts.displayName("\\u200b\\u2028\\u200e\\u00a0").isEmpty(),"no invisible only labels");
   hosts=new PollHosts(base,token,A,"","",new JSONArray().put(active.put("name",wide+"x")).put(other.put("name",wide+"y")));
   check(hosts.find(base,token).name.equals(wide)&&hosts.find("https://other","fixture-"+B).name.equals("🙂".repeat(28)+" (2)"),
     "code point safe truncation still distinguishes collisions");
   check(hosts.find(base,"stale")==null&&!hosts.active.equals(PendingNotifications.identity(base,token)),
     "a display name cannot make a paired host legacy");
   JSONObject untrusted=row("Bad",B,route(base,"")).put("token",token);
   hosts=new PollHosts(base,token,"","","",new JSONArray().put(active).put(untrusted),"Manual");
   check(hosts.active.isEmpty()&&hosts.find(base,token)==null&&hosts.find("https://elsewhere",token)!=null,
     "conflicting host identity never falls back to unverified legacy or drops unrelated routes");
   hosts=new PollHosts(base,token,A,"","",new JSONArray().put(untrusted));
   check(hosts.active.isEmpty()&&hosts.hosts.isEmpty(),"no reassignment of active grant to another host");
   JSONObject pinned=row("Desk",A,route(base,""),route(base,PIN));
   hosts=new PollHosts(base,token,A,"","",new JSONArray().put(pinned));
   check(hosts.hosts.isEmpty(),"conflicting TLS pins are not resolved by row order");
   hosts=new PollHosts(base,token,"","","",new JSONArray()," 手动备注\\u202e ");
   check(hosts.find(base,token).title("审批").equals("手动备注 · 审批"),"manual top-level label is sanitized");
   hosts=new PollHosts(base,token,"","","",new JSONArray());
   check(hosts.find(base,token).title("审批").equals("审批"),"old client without a label");
  }
  static void selection(JSONObject desktop){
   PollHosts old=new PollHosts("http://legacy/","old","","","",null);
   check(old.hosts.size()==1&&old.active.equals(PendingNotifications.identity("http://legacy","old")),"legacy scope retained");
   PollHosts mixed=new PollHosts("http://legacy","old","","","",new JSONArray().put(desktop).put(desktop)
     .put(row("bad",B,route("https://user:secret@host",""),route("https://bad/?token=x",""),route("http://host",PIN))));
   check(mixed.hosts.size()==2,"active legacy route plus only valid paired entries");
   PollHosts.Host host=mixed.hosts.get(mixed.find("https://desktop","fixture-"+A).key);
   PollHosts.Selection pick=new PollHosts.Selection(host);
   PollHosts.Route stale=pick.route();pick.failure(stale,401);pick.success(stale);
   check(pick.route()!=stale&&pick.needsProof(0),"late success cannot return to stale route");
   for(int i=1;i<9;i++)pick.failure(pick.route(),401);
   check(pick.expired(),"auth denied on all routes for three rounds");
   pick.success(pick.route());check(!pick.expired(),"a verified poll recovers expired owner");
   check(new PollHosts("http://legacy","old",A,"","",new JSONArray()).hosts.isEmpty(),"filtered paired entry cannot fall back unverified");
  }
  public static void main(String[] args)throws Exception{
   JSONObject pairs=new JSONObject();
   for(int n=1;n<=8;n++)pairs.put("relay"+n,new JSONObject());
   check(!RelayPairCapacity.accepts(pairs,"ninth")&&RelayPairCapacity.accepts(pairs,"relay1"),"eight live slots");
   pairs.put("relay1",new JSONObject().put("required",true));
   check(RelayPairCapacity.accepts(pairs,"ninth"),"TLS guard has no live slot");
   pairs.put("ninth",new JSONObject());
   check(!RelayPairCapacity.accepts(pairs,"relay1"),"restoring guard still needs a slot");
   long[] delays={500,1000,2000,2000,2000,2000,4000,8000,16000,30000,30000};
   for(int i=0;i<delays.length;i++){
    check(RemotePollService.retryDelay(i+1,30000)==delays[i],"fast transient retries then quiet backoff");
    check(RemotePollService.retryDelay(i+1,1500)<=1500,"configured ceiling");
   }
   check(RemotePollService.waitMillis(8)==25000&&RemotePollService.waitMillis(9)==12500
     &&RemotePollService.waitMillis(16)==12500&&RemotePollService.waitMillis(48)==4166,"bounded listener waves");
   try(RemotePollService.PollReader reader=new RemotePollService.PollReader(new java.io.ByteArrayInputStream(new byte[12*1024*1024+1]))){
     try {reader.read();throw new AssertionError("poll size");}
     catch(java.io.IOException expected){check(expected.getMessage().contains("too large"),"decoded poll limit");}
   }
   JSONObject desktop=row("Desktop",A,route("http://stale",""),route("https://badpin",B+A),route("https://desktop",PIN));
   JSONObject laptop=row("Laptop",B,route("https://laptop",""));
   JSONObject slow=row("Slow",C,route("https://slow",""));
   selection(desktop);
   labels();
   check(!PairedRoute.pinMatches(null,"https://plain",PIN,false)
     &&PairedRoute.pinMatches(null,"https://plain",PIN,true)
     &&!PairedRoute.pinMatches(null,"https://plain",B+A,true),"plaintext opt-in never bypasses the fingerprint");
   new java.security.SecureRandom().nextBytes(new byte[16]);
   RemotePollService s=new RemotePollService();
   SharedPreferences p=s.getSharedPreferences("dsh_remote_bg",0);
   p.edit().putBoolean("notify_pending",true).putString("base","https://desktop").putString("token","fixture-"+A)
     .putString("pairing_id",A).putInt("seq_mux",8).putString("epoch_mux","epoch-"+A).putBoolean("seeded_mux",true).apply();
   JSONObject input=config(A,"https://desktop",slow,desktop,laptop);
   PollStore.replace(s,p,p.edit(),input,true);
   PollHosts all=PollStore.read(p);
   PendingNotifications.Owner a=all.find("https://desktop","fixture-"+A),b=all.find("https://laptop","fixture-"+B),
     c=all.find("https://slow","fixture-"+C),lan=all.find("http://stale","fixture-"+A);
   String pa=all.hosts.get(a.key).prefix,pb=all.hosts.get(b.key).prefix,pc=all.hosts.get(c.key).prefix;
   check(a.key.equals(lan.key)&&!b.key.equals(a.key)&&all.find("https://desktop","wrong")==null,"logical identity per host and credential");
   check(p.getInt(pa+"seq_mux",0)==8&&!p.contains("seq_mux")&&!p.contains(pb+"seq_mux"),"one-time cursor migration only for old active host");
   p.edit().putBoolean(pb+"seeded_mux",true).putBoolean(pc+"seeded_mux",true).apply();
   s.onCreate();
   try{
    check(s.onStartCommand(null,0,1)==Service.START_STICKY,"enabled receiver");
    check(E2eeBridge.blocked.await(5,TimeUnit.SECONDS),"one host deliberately stalled");
    long until=System.currentTimeMillis()+5000;
    while(System.currentTimeMillis()<until&&!(p.contains(pa+"seq_host")&&p.contains(pb+"seq_host")
       &&p.contains(pc+"seq_host")&&p.getInt(pa+"seq_mux",0)==21&&p.contains(pb+"seq_mux")))Thread.sleep(10);
    synchronized(PendingNotifications.class){
     check(E2eeBridge.invalid.get()==0&&E2eeBridge.requests.get()==6&&E2eeBridge.staleProbes.get()>0,
       "both channels on all hosts, no bearer sent to wrong host or unpinned relay");
     check(p.getInt(pa+"seq_mux",0)==21&&p.getInt(pb+"seq_mux",0)==41&&p.getInt(pa+"seq_host",0)==20
       &&p.getInt(pb+"seq_host",0)==40&&("epoch-"+B).equals(p.getString(pb+"epoch_mux","")),"independent sequences and epochs");
     check(p.getLong(pa+"last_success_at",0)>0&&p.getLong(pb+"last_success_at",0)>0,"both hosts have independent health records");
     check(s.manager.active.size()==4,"separate summary and approval per responding host");
     verify(a,s.manager.active.get(a.key),false);verify(b,s.manager.active.get(b.key),true);
     verify(a,s.manager.active.get(a.key+":a:same-id"),false);verify(b,s.manager.active.get(b.key+":a:same-id"),false);
     p.edit().putBoolean("notify_inbox",true).putString(pa+"inbox_notice",A+A).apply();
     String marker=A.substring(0,24);
     int beforeFiles=s.manager.posts;
     s.inboxSnapshot(p,a,pa,B+B,marker);
     check(s.manager.posts==beforeFiles,"stale subscription");
     s.inboxSnapshot(p,a,pa,A+A,marker);
     s.inboxSnapshot(p,a,pa,A+A,marker);
     check(s.manager.posts==beforeFiles+1&&s.manager.active.containsKey("inbox:"+a.key),"private file reminder once");
     s.inboxSnapshot(p,a,pa,A+A,"");
     check(!s.manager.active.containsKey("inbox:"+a.key),"clear on acceptance");
     int posts=s.manager.posts;
     PendingNotifications.handle(s,lan,event("approval/requested","same-id"),true);
     check(s.manager.posts==posts,"same host replayed through alternate URL remains deduplicated");
     p.edit().putBoolean(pb+"expired",true).apply();
     laptop.put("name","工作电脑");
     PollStore.replace(s,p,p.edit(),config(B,"https://laptop",laptop,desktop,slow),true);
     PendingNotifications.Owner renamed=PollStore.read(p).find(b.base,b.token);
     check(renamed.name.equals("工作电脑")&&renamed.key.equals(b.key)&&p.getBoolean(pb+"expired",false)
       &&p.getInt(pb+"seq_mux",0)==41,"renaming preserves identity, cursor and credential expiry");
     check(PollStore.read(p).active.equals(b.key)&&s.manager.active.size()==4,"switching current computer keeps the other notifications");
     RemotePollService.readMessages(b.key,"T",TaskNotifications.nextStamp(),41);
     verify(renamed,s.manager.active.get(b.key),false);
     RemotePollService.readMessages(a.key,"S",TaskNotifications.nextStamp(),21);
     check(!s.manager.active.containsKey(a.key)&&s.manager.active.containsKey(b.key),"reading same-named session is host-scoped");
     TaskNotifications.handle(s,lan,status("S",true),true,false);TaskNotifications.handle(s,a,status("S",false),true,false);
     check(s.manager.active.size()==4,"one task result even across route change");
     PollStore.replace(s,p,p.edit(),config(B,"https://laptop",laptop),true);
     check(s.manager.active.size()==2&&!p.contains(pa+"seq_mux")&&!p.contains(pc+"seq_host")&&p.contains(pb+"seq_mux")
       &&!p.contains(pa+"last_success_at")&&p.contains(pb+"last_success_at"),
       "removal cancels only the removed owners and drops only their cursors");
    }
    E2eeBridge.releaseSlow.countDown();
    check(E2eeBridge.finished.await(5,TimeUnit.SECONDS),"removed host replied after revocation");
    synchronized(PendingNotifications.class){
     check(!p.contains(pc+"seq_mux")&&s.manager.active.size()==2,"stale response cannot post or advance a removed cursor");
     check(E2eeBridge.requests.get()==6,"saving identical routes and switching active do not restart polling");
     PollStore.replace(s,p,p.edit(),config(B,"https://laptop",laptop).put("intervalMin",1),true);
    }
    check(E2eeBridge.refresh.await(5,TimeUnit.SECONDS),"a new interval refreshes each channel at its own cursor and epoch");
    synchronized(PendingNotifications.class){
     check(!PollStore.replace(s,p,p.edit(),config(B,"https://laptop"),true)&&!p.getBoolean("enabled",true)&&s.manager.active.isEmpty(),
       "empty membership revokes old hosts even if requested enabled");
    }
   }finally{E2eeBridge.releaseSlow.countDown();s.onDestroy();}
   System.out.println("multi-host polling passed");
  }
 }`
}
