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
    static readonly uint[] keys = {0,0x20,0x4D,0x23};
    static readonly string[] actions = {"","start","mute","end"};
    static int Main(string[] args) {
        uint[] mods = {0,3,3,3};
        if(args.Length!=0 && args.Length!=3)return 2;
        for(int i=1;i<=args.Length;i++){
            string[] pair=args[i-1].Split('.');
            if(pair.Length!=2 || !uint.TryParse(pair[0],out mods[i]) || !uint.TryParse(pair[1],out keys[i]))return 2;
            if(mods[i]<1 || mods[i]>7 || mods[i]==4 || keys[i]<32 || keys[i]>130)return 2;
        }
        var ids=new List<int>();
        try {
            for(int i=1;i<=3;i++)if(RegisterHotKey(IntPtr.Zero,i,0x4000|mods[i],keys[i]))ids.Add(i);
            Console.WriteLine("keys-"+String.Join("",ids));
            if(ids.Count==0)return 1;
            var exit=new Thread(()=>{while(Console.ReadLine()!=null){} Environment.Exit(0);});
            exit.IsBackground=true;exit.Start();
            Msg msg;
            while(GetMessage(out msg,IntPtr.Zero,0,0)>0){
                if(msg.message!=0x0312)continue;
                int id=(int)msg.wParam.ToUInt32();
                if(!ids.Contains(id)||unchecked((uint)Environment.TickCount-msg.time)>1000)continue;

                Console.WriteLine(actions[id]);
            }
        }finally{foreach(var id in ids)UnregisterHotKey(IntPtr.Zero,id);}
        return 0;
    }
}