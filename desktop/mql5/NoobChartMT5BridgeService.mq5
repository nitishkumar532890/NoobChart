//+------------------------------------------------------------------+
//|                                   NoobChartMT5BridgeService.mq5  |
//|                        NoobChart Desktop <-> MetaTrader 5Bridge  |
//+------------------------------------------------------------------+
#property service
#property copyright "NoobChart"
#property link      "https://www.noobchart.com"
#property version   "1.00"

#include <NoobChartBridgeCore.mqh>

void OnStart()
{
   Print("[NoobChart] MT5 Bridge Service starting...");
   NcBridgeInit("service");
   while(!IsStopped())
   {
      NcBridgeLoopStep();
      Sleep(45);
   }
   Print("[NoobChart] MT5 Bridge Service stopped.");
}
