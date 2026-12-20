// Worker 2 only. Preserve the original bridge's data protocol and EA installation.
#property version "1.00"
#include "NoobChartW2Core.mqh"
int delayMs=0;
void cadence(){
   int next=w2ActiveAt!=0 && GetTickCount64()-w2ActiveAt<6000 ? 48 : 180;
   if(delayMs==next)return;
   if(delayMs>0)EventKillTimer();
   delayMs=EventSetMillisecondTimer(next)?next:0;
}
int OnInit(){
   NcBridgeInit("ea");
   cadence();
   return delayMs>0 ? INIT_SUCCEEDED : INIT_FAILED;
}
void OnTick(){
   if(!NcShouldYieldEaToService()){
      NcEmitHotTicks();
      cadence();
   }
}
void OnTimer(){
   NcBridgeLoopStep();
   cadence();
}
void OnDeinit(const int reason){ EventKillTimer(); }
