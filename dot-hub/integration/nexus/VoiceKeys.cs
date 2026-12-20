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
    [StructLayout(LayoutKind.Sequential)]
    struct Device {
        public ushort page, usage;
        public uint flags;
        public IntPtr target;
    }
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    static extern IntPtr CreateWindowEx(uint styleEx,string cls,string name,uint style,int x,int y,int w,int h,IntPtr parent,IntPtr menu,IntPtr instance,IntPtr param);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr hwnd);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr DefWindowProc(IntPtr hwnd,uint msg,UIntPtr wp,IntPtr lp);
    [DllImport("user32.dll")] static extern bool RegisterRawInputDevices([In] Device[] devices,uint count,uint size);
    [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr handle,uint command,IntPtr data,ref uint size,uint header);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    static bool Mouse(uint key){return key==5 || key==6;}
    static uint Modifiers(){
        if(GetAsyncKeyState(0x5B)<0 || GetAsyncKeyState(0x5C)<0)return 0;
        return (GetAsyncKeyState(18)<0?1u:0u)|(GetAsyncKeyState(17)<0?2u:0u)|(GetAsyncKeyState(16)<0?4u:0u);
    }
    // RAWMOUSE.usButtonFlags. Only a side-button down can issue a command.
    internal static int MatchMouse(int flags,uint held,uint[] codes,uint[] mods){
        int down=flags & 0x0140;
        uint key=down==0x0040?5u:down==0x0100?6u:0u;
        if(key!=0)for(int i=1;i<=3;i++)if(codes[i]==key && mods[i]==held)return i;
        return 0;
    }
    const int BufferSize=128;
    static int ReadMouse(IntPtr handle,IntPtr buffer,uint[] mods){
        uint size=BufferSize, header=(uint)(8+2*IntPtr.Size);
        uint bytes=GetRawInputData(handle,0x10000003,buffer,ref size,header);
        if(bytes<header+8 || bytes>BufferSize || Marshal.ReadInt32(buffer)!=0)return 0;
        int flags=Marshal.ReadInt16(buffer,(int)header+4);
        return (flags & 0x0140)==0 ? 0 : MatchMouse(flags,Modifiers(),keys,mods);
    }
    static readonly uint[] keys = {0,0x20,0x4D,0x23};
    static readonly string[] actions = {"","start","mute","end"};
    static int Main(string[] args) {
        uint[] mods = {0,3,3,3};
        bool confirm=args.Length==2 && args[0]=="--validate";
        if(confirm)args=new[]{args[1]};
        if(!confirm && args.Length!=0 && args.Length!=3)return 2;
        for(int i=1;i<=args.Length;i++){
            string[] pair=args[i-1].Split('.');
            if(pair.Length!=2 || !uint.TryParse(pair[0],out mods[i]) || !uint.TryParse(pair[1],out keys[i]))return 2;
            if(mods[i]<1 || mods[i]>7 || mods[i]==4 || (!Mouse(keys[i]) && !(confirm && keys[i]==13 && mods[i]!=1) && (keys[i]<32 || keys[i]>130)))return 2;
        }
        var ids=new List<int>();
        IntPtr window=IntPtr.Zero, buffer=IntPtr.Zero;
        try {
            if(Array.Exists(keys,Mouse)){
                // HWND_MESSAGE and RIDEV_INPUTSINK. Leave normal delivery to the game intact.
                window=CreateWindowEx(0,"STATIC",null,0,0,0,0,0,new IntPtr(-3),IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
                var mouse=new Device {page=1,usage=2,flags=0x100,target=window};
                if(window!=IntPtr.Zero && RegisterRawInputDevices(new[]{mouse},1,(uint)Marshal.SizeOf(typeof(Device))))
                    buffer=Marshal.AllocHGlobal(BufferSize);
            }
            for(int i=1;i<=(confirm?1:3);i++)
                if(Mouse(keys[i]) ? buffer!=IntPtr.Zero : RegisterHotKey(IntPtr.Zero,i,0x4000|mods[i],keys[i]))ids.Add(i);
            Console.WriteLine("keys-"+String.Join("",ids));
            if(ids.Count==0)return 1;
            var exit=new Thread(()=>{while(Console.ReadLine()!=null){} Environment.Exit(0);});
            exit.IsBackground=true;exit.Start();
            Msg msg;
            while(GetMessage(out msg,IntPtr.Zero,0,0)>0){
                int id=0;
                bool fresh=unchecked((uint)Environment.TickCount-msg.time)<=1000;
                if(msg.message==0x00FF && msg.hwnd==window){
                    if(fresh && buffer!=IntPtr.Zero)id=ReadMouse(msg.lParam,buffer,mods);
                    DefWindowProc(msg.hwnd,msg.message,msg.wParam,msg.lParam);
                }else if(fresh && msg.message==0x0312)id=(int)msg.wParam.ToUInt32();
                if(id!=0 && ids.Contains(id))Console.WriteLine(confirm?"validate":actions[id]);
            }
        }finally{
            foreach(var id in ids)if(!Mouse(keys[id]))UnregisterHotKey(IntPtr.Zero,id);
            if(window!=IntPtr.Zero)DestroyWindow(window);
            if(buffer!=IntPtr.Zero)Marshal.FreeHGlobal(buffer);
        }
        return 0;
    }
}
