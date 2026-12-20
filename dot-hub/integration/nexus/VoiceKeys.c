// Les touches sont enregistrées uniquement pendant la connexion au Hub.
#include <Carbon/Carbon.h>
#include <ApplicationServices/ApplicationServices.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <pthread.h>
static const char *names[] = {"","start","mute","end"};
static unsigned mouseCode[3], mouseMods[3];
static int heldButton[2];
static const CGEventSourceStateID session = kCGEventSourceStateCombinedSessionState;
// Poll only the selected side buttons. No event tap or click suppression.
static void pollButtons(EventLoopTimerRef timer, void *ctx) {
  for (unsigned b=0;b<2;b++) {
    unsigned code=5+b;
    if(mouseCode[0]!=code && mouseCode[1]!=code && mouseCode[2]!=code)continue;
    int wasDown=heldButton[b];
    heldButton[b]=CGEventSourceButtonState(session,(CGMouseButton)(3+b));
    if(!heldButton[b] || wasDown)continue;
    CGEventFlags flags=CGEventSourceFlagsState(session);
    if(flags&kCGEventFlagMaskCommand)continue;
    unsigned mod=((flags&kCGEventFlagMaskAlternate)?1:0) |
                 ((flags&kCGEventFlagMaskControl)?2:0) |
                 ((flags&kCGEventFlagMaskShift)?4:0);
    for(unsigned i=0;i<3;i++)
      if(mouseCode[i]==code && mouseMods[i]==mod){puts(names[i+1]);break;}
  }
}
static void *watch(void *unused) {
  while (getchar() != EOF) {}
  _exit(0);
}
static OSStatus hotkey(EventHandlerCallRef handler, EventRef event, void *ctx) {
  EventHotKeyID id;
  if (GetEventParameter(event,kEventParamDirectObject,typeEventHotKeyID,NULL,sizeof id,NULL,&id)!=noErr ||
      id.signature!='DotK' || id.id<1 || id.id>3) return eventNotHandledErr;
  static int held[4] = {0};
  if(GetEventKind(event)==kEventHotKeyReleased)held[id.id]=0;
  else if(!held[id.id]) {held[id.id]=1;puts(names[id.id]);}
  return noErr;
}
static int nativeKey(unsigned code){
  static const int letters[]={0,11,8,2,14,3,5,4,34,38,40,37,46,45,31,35,12,15,1,17,32,9,13,7,16,6};
  static const int digits[]={29,18,19,20,21,23,22,26,28,25};
  static const int nav[]={49,116,121,119,115,123,126,124,125};
  static const int function[]={122,120,99,118,96,97,98,100,101,109,103,111,105,107,113,106,64,79,80};
  if(code==13)return kVK_Return;
  if(code>=65&&code<=90)return letters[code-65];
  if(code>=48&&code<=57)return digits[code-48];
  if(code>=32&&code<=40)return nav[code-32];
  if(code>=112&&code<=130)return function[code-112];
  return -1;
}
int main(int argc,char **argv) {
  int validate=argc==3 && strcmp(argv[1],"--validate")==0;
  if(validate){names[1]="validate";argv++;argc--;} else if(argc!=4&&argc!=1)return 2;
  setvbuf(stdout,NULL,_IONBF,0);
  pthread_t worker;
  if(pthread_create(&worker,NULL,watch,NULL)!=0)return 2;
  EventTypeSpec events[]={{kEventClassKeyboard,kEventHotKeyPressed},{kEventClassKeyboard,kEventHotKeyReleased}};
  if(InstallEventHandler(GetApplicationEventTarget(),hotkey,2,events,NULL,NULL)!=noErr)return 2;
  UInt32 keys[]={kVK_Space,kVK_ANSI_M,kVK_End}, mods[]={controlKey|optionKey,controlKey|optionKey,controlKey|optionKey};
  for(int i=0;i<argc-1;i++){
    unsigned mod,key;
    if(sscanf(argv[i+1],"%u.%u",&mod,&key)!=2||mod<1||mod>7||mod==4)return 2;
    if(key==5 || key==6){
      mouseCode[i]=key;
      mouseMods[i]=mod;
      heldButton[key-5]=CGEventSourceButtonState(session,(CGMouseButton)(key-2));
      continue;
    }
    if(key==13 && (!validate || mod==1))return 2;
    if(nativeKey(key)<0)return 2;
    keys[i]=nativeKey(key);
    mods[i]=((mod&1)?optionKey:0)|((mod&2)?controlKey:0)|((mod&4)?shiftKey:0);
  }
  EventHotKeyRef refs[3]={0};
  EventLoopTimerRef timer=NULL;
  if(mouseCode[0] || mouseCode[1] || mouseCode[2]){
    if(InstallEventLoopTimer(GetMainEventLoop(),0,0.01,pollButtons,NULL,&timer)!=noErr)return 1;
  }
  int count=0;
  printf("keys-");
  for(UInt32 i=0;i<(validate?1:3);i++){
    EventHotKeyID key={'DotK',i+1};
    if(mouseCode[i] || RegisterEventHotKey(keys[i],mods[i],key,GetApplicationEventTarget(),0,&refs[i])==noErr){
      printf("%u",(unsigned)i+1);count++;
    }
  }
  puts("");
  if(!count)return 1;
  // The legacy application loop is unavailable on arm64. Dispatch queued
  // events on the main thread without opening or activating a window.
  EventRef event;
  while(ReceiveNextEvent(0,NULL,kEventDurationForever,true,&event)==noErr){
    SendEventToEventTarget(event,GetEventDispatcherTarget());
    ReleaseEvent(event);
  }
  return 0;
}
