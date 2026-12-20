//+------------------------------------------------------------------+
//|                                         NoobChartMT5BridgeEA.mq5 |
//|                        NoobChart Desktop <-> MetaTrader 5 Bridge |
//+------------------------------------------------------------------+
#property copyright "NoobChart"
#property link      "https://www.noobchart.com"
#property version   "1.00"

#include <NoobChartBridgeCore.mqh>

int OnInit()
{
   Print("[NoobChart] MT5 Bridge EA initializing on ", _Symbol);
   NcBridgeInit("ea");
   EventSetMillisecondTimer(50);
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTick()
{
   if(!NcShouldYieldEaToService())
   {
      NcEmitHotTicks();
   }
}

void OnTimer()
{
   NcBridgeLoopStep();
}
