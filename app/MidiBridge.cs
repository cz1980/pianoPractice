using System;
using System.Text;
using System.Threading;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;

// Use the Windows MIDI input timestamp, independent of UI or pipe latency.
class MidiBridge {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Caps {
        public ushort mid,pid;
        public uint version;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string name;
        public uint support;
    }
    delegate void Callback(IntPtr handle, uint message, UIntPtr instance, UIntPtr data, UIntPtr elapsed);
    [DllImport("winmm.dll")] static extern uint midiInGetNumDevs();
    [DllImport("winmm.dll")] static extern uint midiInGetDevCapsW(UIntPtr device,out Caps caps,uint size);
    [DllImport("winmm.dll")] static extern uint midiInOpen(out IntPtr handle,uint device,Callback cb,UIntPtr instance,uint flags);
    [DllImport("winmm.dll")] static extern uint midiInStart(IntPtr h);
    [DllImport("winmm.dll")] static extern uint midiInReset(IntPtr h);
    [DllImport("winmm.dll")] static extern uint midiInClose(IntPtr h);
    [DllImport("winmm.dll")] static extern uint midiOutOpen(out IntPtr h,UIntPtr id,UIntPtr cb,UIntPtr instance,uint flags);
    [DllImport("winmm.dll")] static extern uint midiOutShortMsg(IntPtr h,uint msg);
    [DllImport("winmm.dll")] static extern uint midiOutReset(IntPtr h);
    [DllImport("winmm.dll")] static extern uint midiOutClose(IntPtr h);
    static BlockingCollection<string> output = new BlockingCollection<string>();
    static Callback handler=Receive;
    static IntPtr port;
    static IntPtr synth;
    static int generation;
    static long origin;
    static void Receive(IntPtr h,uint message,UIntPtr tag,UIntPtr data,UIntPtr elapsed) {
        if(message!=0x3C3 && message!=0x3CC)return;
        output.Add("key "+tag.ToUInt32()+" "+data.ToUInt32()+" "+(origin+elapsed.ToUInt32()));
    }
    static void Close(){
        if(port==IntPtr.Zero)return;
        midiInReset(port);
        midiInClose(port);
        port=IntPtr.Zero;
    }
    static bool Synth(){
        if(synth!=IntPtr.Zero)return true;
        return midiOutOpen(out synth,new UIntPtr(uint.MaxValue),UIntPtr.Zero,UIntPtr.Zero,0)==0;
    }
    static void Note(uint pitch,uint velocity){
        if(pitch>127||velocity>127||!Synth())return;
        midiOutShortMsg(synth,(velocity==0?0x80u:0x90u)|(pitch<<8)|(velocity<<16));
    }
    static void AllOff(){
        if(synth==IntPtr.Zero)return;
        for(uint ch=0;ch<16;ch++)midiOutShortMsg(synth,0xB0|ch|(123u<<8));
    }
    static void List(){
        var list="list";
        for(uint i=0;i<midiInGetNumDevs();i++){
            Caps c;
            if(midiInGetDevCapsW((UIntPtr)i,out c,(uint)Marshal.SizeOf(typeof(Caps)))==0)
                list+=" "+i+":"+Convert.ToBase64String(Encoding.UTF8.GetBytes(c.name));
        }
        output.Add(list);
    }
    static void Main(){
        new Thread(()=>{try{foreach(var msg in output.GetConsumingEnumerable())Console.WriteLine(msg);}catch{Environment.Exit(0);}}){IsBackground=true}.Start();
        try{
            string cmd;
            while((cmd=Console.ReadLine())!=null){
                if(cmd.StartsWith("note ")){
                    var a=cmd.Split(' ');
                    uint n,v;
                    if(a.Length==3&&uint.TryParse(a[1],out n)&&uint.TryParse(a[2],out v))Note(n,v);
                    continue;
                }
                if(cmd=="piano"){
                    if(Synth()){
                        midiOutShortMsg(synth,0xC000);
                        midiOutShortMsg(synth,0x6407B0);
                        midiOutShortMsg(synth,0x400AB0);
                        output.Add("synth ready");
                    }else output.Add("synth unavailable");
                    continue;
                }
                if(cmd=="alloff"){AllOff();continue;}
                if(cmd=="list"){List();continue;}
                Close();
                uint index;
                if(!uint.TryParse(cmd,out index))continue;
                generation++;
                var result=midiInOpen(out port,index,handler,(UIntPtr)generation,0x30000);
                if(result==0){
                    origin=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    result=midiInStart(port);
                    if(result!=0)Close();
                }
                output.Add("open "+index+" "+generation+" "+result);
            }
        }finally{
            Close();
            AllOff();
            if(synth!=IntPtr.Zero){midiOutReset(synth);midiOutClose(synth);synth=IntPtr.Zero;}
        }
    }
}

