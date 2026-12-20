using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Windows.Forms;
class Launcher {
 [STAThread]
 static void Main(string[] files) {
   string root=AppDomain.CurrentDomain.BaseDirectory;
   try {
     var args=String.Join(" ",files.Where(File.Exists).Select(f=>"\""+Path.GetFullPath(f)+"\""));
     Process.Start(new ProcessStartInfo(Path.Combine(root,@"runtime\desktop\electron.exe"),". "+args){WorkingDirectory=root,UseShellExecute=false});
   } catch(Exception e){MessageBox.Show(e.Message,"ScoreDesk");}
 }
}
