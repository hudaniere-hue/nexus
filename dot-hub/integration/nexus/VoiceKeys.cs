using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

// One process per connected local Hub. No hooks, window activation or input injection.
internal static class VoiceKeys {
    [StructLayout(LayoutKind.Sequential)]
    struct Msg {
        public IntPtr hwnd;
        public uint message;
        public UIntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int x, y;
        public uint reserved;
    }
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hwnd,int id,uint modifiers,uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd,int id);
    [DllImport("user32.dll")] static extern int GetMessage(out Msg msg,IntPtr hwnd,uint min,uint max);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    static readonly uint[] keys = {0,0x20,0x4D,0x23};
    static readonly string[] actions = {"","start","mute","end"};
    static int Main() {
        var ids=new List<int>();
        try {
            for(int i=1;i<=3;i++)if(RegisterHotKey(IntPtr.Zero,i,0x4003,keys[i]))ids.Add(i);
            Console.WriteLine("keys-"+String.Join("",ids));
            if(ids.Count==0)return 1;
            var exit=new Thread(()=>{while(Console.ReadLine()!=null){} Environment.Exit(0);});
            exit.IsBackground=true;exit.Start();
            Msg msg;
            while(GetMessage(out msg,IntPtr.Zero,0,0)>0){
                if(msg.message!=0x0312)continue;
                int id=(int)msg.wParam.ToUInt32();
                if(!ids.Contains(id)||unchecked((uint)Environment.TickCount-msg.time)>1000)continue;
                if(GetAsyncKeyState(17)>=0 || GetAsyncKeyState(18)>=0 || GetAsyncKeyState((int)keys[id])>=0)continue;
                Console.WriteLine(actions[id]);
            }
        }finally{foreach(var id in ids)UnregisterHotKey(IntPtr.Zero,id);}
        return 0;
    }
}