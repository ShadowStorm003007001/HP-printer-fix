using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Printing;
using System.Collections.Generic;
using System.Text;
using System.Web.Script.Serialization;

namespace Zhixu
{
    public class PageSpec
    {
        public string image { get; set; }
        public double widthIn { get; set; }
        public double heightIn { get; set; }
        public bool landscape { get; set; }
        public bool rotate180 { get; set; }
    }

    public class PrintSpec
    {
        public string printer { get; set; }
        public string documentName { get; set; }
        public string outputFile { get; set; }
        public bool useDefaultController { get; set; }
        public PageSpec[] pages { get; set; }
    }

    class Program
    {
        static PrintSpec spec;
        static int pageIndex = 0;

        static string JsonEscape(string s)
        {
            if (s == null) return "";
            var sb = new StringBuilder();
            foreach (char c in s)
            {
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 32) sb.Append("\\u" + ((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }

        static void OnQueryPageSettings(object sender, QueryPageSettingsEventArgs e)
        {
            if (pageIndex >= spec.pages.Length) return;
            PageSpec p = spec.pages[pageIndex];
            try
            {
                int pw = (int)Math.Round(Math.Min(p.widthIn, p.heightIn) * 100.0);
                int ph = (int)Math.Round(Math.Max(p.widthIn, p.heightIn) * 100.0);
                PaperSize match = null;
                foreach (PaperSize ps in e.PageSettings.PrinterSettings.PaperSizes)
                {
                    if (Math.Abs(ps.Width - pw) <= 8 && Math.Abs(ps.Height - ph) <= 8)
                    {
                        match = ps;
                        break;
                    }
                }
                if (match != null) e.PageSettings.PaperSize = match;
                e.PageSettings.Landscape = p.landscape;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("QueryPageSettings warning: " + ex.Message);
            }
        }

        static void OnPrintPage(object sender, PrintPageEventArgs e)
        {
            if (pageIndex >= spec.pages.Length) { e.HasMorePages = false; return; }
            PageSpec p = spec.pages[pageIndex];
            using (Image img = Image.FromFile(p.image))
            {
                // 双面第二面：按固定翻纸方向放回后，背面走纸相对第一面上下倒置。
                // 仅此趟把页图旋转 180°；其它单面/第一面完全不旋转。
                if (p.rotate180) img.RotateFlip(RotateFlipType.Rotate180FlipNone);
                Graphics g = e.Graphics;
                GraphicsState state = g.Save();
                g.CompositingQuality = CompositingQuality.HighQuality;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.SmoothingMode = SmoothingMode.HighQuality;
                g.PageUnit = GraphicsUnit.Display;
                // 把逻辑原点从可打印区左上角平移到物理纸页左上角，再铺满整张纸。
                float hx = e.PageSettings.HardMarginX;
                float hy = e.PageSettings.HardMarginY;
                g.TranslateTransform(-hx, -hy);
                g.DrawImage(img, new RectangleF(0, 0, e.PageBounds.Width, e.PageBounds.Height));
                g.Restore(state);
            }
            pageIndex++;
            e.HasMorePages = pageIndex < spec.pages.Length;
        }

        [STAThread]
        static int Main(string[] args)
        {
            Console.OutputEncoding = Encoding.UTF8;
            try
            {
                if (args.Length < 1) throw new Exception("缺少打印规格文件参数。");
                string json = File.ReadAllText(args[0], Encoding.UTF8);
                JavaScriptSerializer ser = new JavaScriptSerializer();
                ser.MaxJsonLength = 16 * 1024 * 1024;
                spec = ser.Deserialize<PrintSpec>(json);
                if (spec == null || spec.pages == null || spec.pages.Length == 0) throw new Exception("打印规格为空。");
                if (String.IsNullOrEmpty(spec.printer)) throw new Exception("没有指定打印机。");
                if (String.IsNullOrEmpty(spec.documentName)) spec.documentName = "ZHIXU-PRINT";

                PrintDocument pd = new PrintDocument();
                pd.PrinterSettings.PrinterName = spec.printer;
                if (!pd.PrinterSettings.IsValid) throw new Exception("打印机不可用：找不到已安装的打印机「" + spec.printer + "」。");
                // 红线：每个作业都对 DEVMODE 强制 dmDuplex=DMDUP_SIMPLEX（.NET Duplex.Simplex）。
                pd.PrinterSettings.Duplex = Duplex.Simplex;
                pd.PrinterSettings.Copies = 1;
                pd.PrinterSettings.Collate = false;
                pd.DocumentName = spec.documentName;

                if (!String.IsNullOrEmpty(spec.outputFile) && !spec.useDefaultController)
                {
                    string dir = Path.GetDirectoryName(spec.outputFile);
                    if (!String.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                    pd.PrinterSettings.PrintFileName = spec.outputFile;
                    pd.PrinterSettings.PrintToFile = true;
                }

                pd.QueryPageSettings += OnQueryPageSettings;
                pd.PrintPage += OnPrintPage;
                // Microsoft Print to PDF 在 StandardPrintController 下会以 Win32 5 (拒绝访问) 失败；
                // 对这类虚拟打印机保留 .NET 的默认 PrintController（由驱动显示自己的另存为窗口）。
                if (!spec.useDefaultController) pd.PrintController = new StandardPrintController();
                pd.Print();
                Console.WriteLine("{\"ok\":true,\"duplex\":\"Simplex\",\"pages\":" + spec.pages.Length + "}");
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine(ex.ToString());
                int native = 0;
                try { System.ComponentModel.Win32Exception w = ex as System.ComponentModel.Win32Exception; if (w != null) native = w.NativeErrorCode; } catch {}
                Console.WriteLine("{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\",\"type\":\"" + JsonEscape(ex.GetType().FullName) + "\",\"native\":" + native + "}");
                return 2;
            }
        }
    }
}