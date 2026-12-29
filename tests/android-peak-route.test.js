'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const android = require('./fixtures/android-multi-poll.cjs')
const app = path.join(__dirname, '../android/app/src/main/java/com/dshremote/app')
const read = name => fs.readFileSync(path.join(app, name + '.java'), 'utf8')

// Compile the unmodified service. Only Android, JSON and the transport are
// fake. Route changes can happen while proving the host or reading a reply.
test('peak policies, alerts and in-flight results belong to the current pairing and relay pin', t => {
  const options = { encoding: 'utf8', windowsHide: true, timeout: 30000 }
  if (spawnSync('javac', ['-version'], options).status !== 0) return t.skip('JDK unavailable')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-peak-route-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.match(read('MainActivity'), /savePeakReminderConfig\(String json\)[^]*?PeakReminderService.configure\(MainActivity.this, value\)/)
  assert.match(read('MainActivity'), /stopPeakReminder\(\)[^]*?PeakReminderService.configure\(MainActivity.this, new JSONObject\(\)\)/)
  const service = read('PeakReminderService')
  const fields = kind => [...new Set([...service.matchAll(/R\.(string|drawable)\.(\w+)/g)]
    .filter(m => m[1] === kind).map(m => m[2]))].map((name, index) => name + '=' + (index + 1)).join(',')
  const classes = {
    'android/os/Build.java': 'package android.os; public class Build { public static class VERSION { public static int SDK_INT=36; } }',
    'android/os/Handler.java': `package android.os; public class Handler {
      public static final java.util.Deque<Runnable> jobs=new java.util.ArrayDeque<>();
      public Handler(Object looper){} public void post(Runnable job){jobs.add(job);}
      public void postDelayed(Runnable job,long delay){jobs.add(job);}
      public void removeCallbacks(Runnable job){jobs.removeIf(row->row==job);}
      public void removeCallbacksAndMessages(Object ignored){jobs.clear();}
    }`,
    'android/content/Intent.java': `package android.content; public class Intent {
      public static int FLAG_ACTIVITY_SINGLE_TOP=1,FLAG_ACTIVITY_CLEAR_TOP=2;
      public Intent(Context c,Class<?> type){} public Intent setFlags(int flags){return this;}
    }`,
    'android/content/Context.java': `package android.content; import android.app.NotificationManager; public class Context {
      public static int MODE_PRIVATE=0; public final NotificationManager nm=new NotificationManager();
      public final SharedPreferences prefs=new SharedPreferences();
      public SharedPreferences getSharedPreferences(String name,int mode){return prefs;}
      public <T>T getSystemService(Class<T> type){return type.cast(nm);}
      public String getString(int id,Object... args){return String.valueOf(id);}
      public void startForegroundService(Intent i){} public void startService(Intent i){} public void stopService(Intent i){}
    }`,
    'android/content/SharedPreferences.java': `package android.content; public class SharedPreferences extends org.json.JSONObject {
      public Editor edit(){return new Editor();} public boolean contains(String k){return has(k);}
      public boolean getBoolean(String k,boolean fallback){return optBoolean(k,fallback);}
      public long getLong(String k,long fallback){return optLong(k,fallback);}
      public String getString(String k,String fallback){return has(k)?optString(k):fallback;}
      public class Editor {
        public Editor putBoolean(String k,boolean b){put(k,b);return this;} public Editor putString(String k,String v){put(k,v);return this;}
        public Editor putLong(String k,long n){put(k,n);return this;} public Editor remove(String k){values.remove(k);return this;} public void apply(){}
      }
    }`,
    'android/app/NotificationManager.java': `package android.app; public class NotificationManager {
      public static int IMPORTANCE_NONE=0,IMPORTANCE_HIGH=4,IMPORTANCE_LOW=2;
      public boolean enabled=true,deny=false;
      public java.util.Map<Integer,Notification> active=new java.util.HashMap<>();
      public boolean areNotificationsEnabled(){return enabled;}
      public void createNotificationChannel(NotificationChannel c){} public NotificationChannel getNotificationChannel(String key){return null;}
      public void notify(String tag,int id,Notification n){notify(id,n);}
      public void notify(int id,Notification n){if(deny)throw new SecurityException();active.put(id,n);}
      public void cancel(int id){if(deny)throw new SecurityException();active.remove(id);}
    }`,
    'android/app/NotificationChannel.java': `package android.app; public class NotificationChannel {
      public NotificationChannel(String id,String name,int importance){} public int getImportance(){return 4;}
    }`,
    'android/app/PendingIntent.java': `package android.app; import android.content.*; public class PendingIntent {
      public static int FLAG_UPDATE_CURRENT=1,FLAG_IMMUTABLE=2;
      public static PendingIntent getActivity(Context c,int id,Intent i,int flags){return new PendingIntent();}
    }`,
    'android/app/Notification.java': `package android.app; import android.content.Context; public class Notification {
      public static String CATEGORY_SERVICE="service",CATEGORY_REMINDER="reminder";public String title;
      public static class Builder {
        private final Notification n=new Notification(); public Builder(Context c,String... channel){}
        public Builder setSmallIcon(int i){return this;} public Builder setColor(int c){return this;}
        public Builder setCategory(String c){return this;} public Builder setContentTitle(String t){n.title=t;return this;}
        public Builder setContentText(String t){return this;} public Builder setContentIntent(PendingIntent p){return this;}
        public Builder setOngoing(boolean b){return this;} public Builder setAutoCancel(boolean b){return this;}
        public Builder setOnlyAlertOnce(boolean b){return this;} public Builder setShowWhen(boolean b){return this;}
        public Notification build(){return n;}
      }
    }`,
    'org/json/JSONArray.java': `package org.json; public class JSONArray {
      private final java.util.List<JSONObject> rows=new java.util.ArrayList<>();
      public JSONArray put(JSONObject row){rows.add(row);return this;} public int length(){return rows.size();}
      public JSONObject optJSONObject(int i){return rows.get(i);} public JSONObject getJSONObject(int i){return rows.get(i);}
    }`,
    'org/json/JSONObject.java': `package org.json; import java.util.*; public class JSONObject {
      private static final Map<String,JSONObject> fixtures=new HashMap<>();
      protected final Map<String,Object> values=new HashMap<>();
      public JSONObject(){} public JSONObject(String key){if(fixtures.containsKey(key))values.putAll(fixtures.get(key).values);}
      public String toString(){String key="fixture-"+fixtures.size();fixtures.put(key,this);return key;}
      public JSONObject put(String k,Object v){values.put(k,v);return this;}
      public Object opt(String k){return values.get(k);} public boolean has(String k){return values.containsKey(k);}
      public JSONObject optJSONObject(String k){return (JSONObject)opt(k);} public JSONArray optJSONArray(String k){return (JSONArray)opt(k);}
      public String optString(String k){return (String)values.getOrDefault(k,"");}
      public int optInt(String k){return (int)optLong(k);}
      public long getLong(String k){return optLong(k);} public long optLong(String k){return optLong(k,0);}
      public long optLong(String k,long d){return ((Number)values.getOrDefault(k,d)).longValue();}
      public boolean getBoolean(String k){return optBoolean(k);} public boolean optBoolean(String k){return optBoolean(k,false);}
      public boolean optBoolean(String k,boolean d){return (Boolean)values.getOrDefault(k,d);}
    }`,
    'com/dshremote/app/R.java': 'package com.dshremote.app; class R { static class string {static int ' + fields('string') +
      ';} static class drawable {static int ' + fields('drawable') + ';} }',
    'com/dshremote/app/MainActivity.java': 'package com.dshremote.app; class MainActivity {}',
    'com/dshremote/app/PairedRoute.java': `package com.dshremote.app; import android.content.Context; class PairedRoute {
      static String seen; static Runnable duringProof=()->{}; static boolean pinOK=true;
      static int check(Context c,String base,String token,String id,String pin,boolean plain){
        seen=id+":"+pin+":"+plain;duringProof.run();return 200;
      }
      static boolean pinMatches(Context c,String base,String pin,boolean plain){return pinOK;}
    }`,
    'com/dshremote/app/E2eeBridge.java': `package com.dshremote.app; import android.content.Context;import java.net.*;import java.io.*;
      class E2eeBridge {
        static Runnable duringPoll=()->{}; static int requests,status=200;
        static Object get(Context c){return E2eeBridge.class;} static void release(HttpURLConnection c){}
        static HttpURLConnection open(Context c,String url)throws Exception{
          return new HttpURLConnection(new URL(url)){
            public boolean usingProxy(){return false;}public void connect(){}public void disconnect(){}
            public int getResponseCode(){
              Test.check("Bearer fixture".equals(getRequestProperty("Authorization"))&&!getInstanceFollowRedirects(),"fixed auth and no redirects");
              requests++;duringPoll.run();return status;
            }
            public InputStream getInputStream(){
              return new ByteArrayInputStream(Test.policy(true).toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
            }
          };
        }
      }`,
    'com/dshremote/app/Test.java': javaTest,
  }
  for (const name of ['android/app/Service.java', 'android/content/pm/ServiceInfo.java', 'android/os/IBinder.java',
    'android/os/SystemClock.java', 'android/os/HandlerThread.java']) classes[name] = android[name]
  const sources = Object.entries(classes).map(([name, code]) => {
    const file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, code)
    return file
  })
  const build = spawnSync('javac', ['-encoding', 'UTF-8', '-d', dir, ...sources, path.join(app, 'PeakReminderService.java'),
    path.join(app, 'PeakReminderPolicy.java')], options)
  assert.equal(build.status, 0, build.stderr || build.error?.message)
  const run = spawnSync('java', ['-cp', dir, 'com.dshremote.app.Test'], options)
  assert.equal(run.status, 0, run.stderr || run.error?.message)
  assert.match(run.stdout, /peak routes passed/)
})

const javaTest = `package com.dshremote.app; import android.os.Handler;import org.json.*;
public class Test {
  static final String a="a".repeat(32),b="b".repeat(32),pin=a+b,next=b+a;
  static final PeakReminderService service=new PeakReminderService();
  static void check(boolean ok,String label){if(!ok)throw new AssertionError(label);}
  static JSONObject route(String id,String key,boolean plain){
    return new JSONObject().put("enabled",true).put("base","https://fixture.invalid").put("token","fixture")
      .put("pairingId",id).put("pairingPin",plain?"":key).put("relayFingerprint",key).put("allowPlainRelay",plain);
  }
  static JSONObject policy(boolean peak){
    long now=System.currentTimeMillis();
    JSONObject event=new JSONObject().put("at",now).put("notifyAt",now-1000L).put("intoPeak",peak);
    return new JSONObject().put("ok",true).put("schema",1).put("source","dsh-cost-meter")
      .put("available",true).put("enabled",true).put("generatedAt",now-2000L).put("validUntil",now+60000L)
      .put("events",new JSONArray().put(event)).put("phase",new JSONObject().put("intoPeak",peak).put("transitions",new JSONArray()));
  }
  static void select(JSONObject value){check(PeakReminderService.configure(service,value),"configured");}
  static void tick(){check(Handler.jobs.size()==1,"only one receiver job");Handler.jobs.remove().run();}
  static void empty(){
    for(String key:new String[]{"schedule","last_fired_at","last_sync_at","status"})
      check(!service.prefs.contains(key),"stale "+key);
    check(!service.nm.active.containsKey(8811)&&!service.nm.active.containsKey(8812),"old phase notifications gone");
    check(service.nm.active.get(8810).title.equals(String.valueOf(R.string.peak_unknown)),"foreground phase cleared");
  }
  public static void main(String[]args){
    service.onCreate();
    try {
      select(route(a,pin,false).put("relayFingerprint",""));
      service.onStartCommand(null,0,1);
      tick();
      check(PairedRoute.seen.equals(a+":"+pin+":false")&&service.nm.active.containsKey(8811),"legacy pin accepted");
      long fired=service.prefs.getLong("last_fired_at",0);
      select(route(a,pin,false));
      check(fired>0&&service.prefs.getLong("last_fired_at",0)==fired,"same binding keeps dedupe");
      select(route(b,pin,false));empty();
      check(!PeakReminderService.configure(service,route(a,pin,false).put("policy",policy(true))),"old JS result cannot reselect A");
      tick();
      check(PairedRoute.seen.equals(b+":"+pin+":false")&&service.nm.active.containsKey(8811),"B polled immediately");
      select(route(b,next,false));empty();
      tick();
      select(route(b,next,true));empty();
      service.nm.enabled=false;
      tick();
      check(PairedRoute.seen.equals(b+":"+next+":true")&&!service.prefs.contains("last_fired_at"),"plain opt-in keeps pin, denied alerts not consumed");
      service.nm.enabled=true;tick();
      check(service.nm.active.containsKey(8811),"re-grant allows due alert");
      select(route(b,pin,true));empty();
      E2eeBridge.duringPoll=()->{select(route(a,pin,true));select(route(b,pin,true));};
      tick();empty();
      // Switch and install a replacement while the previous request fails.
      E2eeBridge.duringPoll=()->{select(route(a,next,false));select(route(a,next,false).put("policy",policy(false)));};
      E2eeBridge.status=500;tick();
      check("ready".equals(service.prefs.getString("status","")),"old failure did not mark replacement offline");
      E2eeBridge.status=200;E2eeBridge.duringPoll=()->{};tick();
      check(service.nm.active.containsKey(8812)&&!service.nm.active.containsKey(8811),"replacement policy wins");
      select(route(a,pin,false));empty();
      int count=E2eeBridge.requests;
      PairedRoute.duringProof=()->select(route(b,pin,false));tick();empty();
      check(E2eeBridge.requests==count,"no bearer after re-binding during proof");
      PairedRoute.duringProof=()->{};PairedRoute.pinOK=false;tick();
      check(E2eeBridge.requests==count&&!service.prefs.contains("schedule"),"lost pin after proof blocks request");
      PairedRoute.pinOK=true;
      select(route(b,next,false));
      service.nm.deny=true;tick();
      check(!service.prefs.contains("last_fired_at"),"permission revoked during delivery");
      service.nm.deny=false;
      service.prefs.edit().putString("schedule",policy(true).put("validUntil",1L).toString()).apply();
      tick();
      check(!service.prefs.contains("last_fired_at")&&!service.prefs.contains("schedule")
        &&"expired".equals(service.prefs.getString("status","")),"expired schedule retired without delivery");
      select(route(b,pin,false));empty();
      E2eeBridge.duringPoll=()->select(new JSONObject());
      tick();
      check(!service.prefs.contains("schedule")&&service.prefs.getString("token","").isEmpty()&&Handler.jobs.isEmpty(),"stop revokes request and credential");
      check(!PeakReminderService.configure(service,route(b,pin,false).put("policy",policy(true))),"stale policy cannot restart receiver");
      System.out.println("peak routes passed");
    } finally {service.onDestroy();}
  }
}`
