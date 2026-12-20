// Les touches sont enregistrées uniquement pendant la connexion au Hub.
#include <Carbon/Carbon.h>
#include <stdio.h>
#include <unistd.h>
#include <pthread.h>
static void *watch(void *unused) {
  while (getchar() != EOF) {}
  _exit(0);
}
static OSStatus hotkey(EventHandlerCallRef handler, EventRef event, void *ctx) {
  EventHotKeyID id;
  if (GetEventParameter(event,kEventParamDirectObject,typeEventHotKeyID,NULL,sizeof id,NULL,&id)!=noErr ||
      id.signature!='DotK' || id.id<1 || id.id>3) return eventNotHandledErr;
  static const char *names[] = {"","start","mute","end"};
  static int held[4] = {0};
  if(GetEventKind(event)==kEventHotKeyReleased)held[id.id]=0;
  else if(!held[id.id]) {held[id.id]=1;puts(names[id.id]);}
  return noErr;
}
int main(void) {
  setvbuf(stdout,NULL,_IONBF,0);
  pthread_t worker;
  if(pthread_create(&worker,NULL,watch,NULL)!=0)return 2;
  EventTypeSpec events[]={{kEventClassKeyboard,kEventHotKeyPressed},{kEventClassKeyboard,kEventHotKeyReleased}};
  if(InstallEventHandler(GetApplicationEventTarget(),hotkey,2,events,NULL,NULL)!=noErr)return 2;
  const UInt32 keys[]={kVK_Space,kVK_ANSI_M,kVK_End};
  EventHotKeyRef refs[3]={0};
  int count=0;
  printf("keys-");
  for(UInt32 i=0;i<3;i++){
    EventHotKeyID key={'DotK',i+1};
    if(RegisterEventHotKey(keys[i],controlKey|optionKey,key,GetApplicationEventTarget(),0,&refs[i])==noErr){
      printf("%u",(unsigned)i+1);count++;
    }
  }
  puts("");
  if(!count)return 1;
  RunApplicationEventLoop();
  return 0;
}
