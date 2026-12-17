// bt-scan.cs - passive Bluetooth LE listener for digital-checkup.
// Compiled by collect/bluetooth.ps1 with the .NET Framework csc.exe into %TEMP%\digital-checkup\cache\ (no user data inside).
// Listens only (passive scan); never connects or pairs. Returns one JSON text per line.
using System;
using System.Collections.Generic;
using System.Text;
using System.Threading;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Advertisement;
using Windows.Devices.Enumeration;
using Windows.Storage.Streams;
public static class DcBt {
  static string Esc(string s) { if (s == null) return ""; var b = new StringBuilder(); foreach (char c in s) { if (c == '"' || c == '\\') { b.Append('\\'); b.Append(c); } else if (c < 32) b.Append(' '); else b.Append(c); } return b.ToString(); }
  static string Hex(IBuffer buf) { var r = DataReader.FromBuffer(buf); var b = new byte[buf.Length]; r.ReadBytes(b); var s = new StringBuilder(); foreach (var x in b) s.Append(x.ToString("x2")); return s.ToString(); }
  public static List<string> Run(int seconds) {
    var lines = new List<string>(); var lk = new object();
    var t0 = DateTime.UtcNow;
    var w = new BluetoothLEAdvertisementWatcher();
    w.ScanningMode = BluetoothLEScanningMode.Passive;
    w.Received += (s, a) => {
      try {
        var ad = a.Advertisement; var sb = new StringBuilder();
        sb.Append("{\"k\":\"ble\",\"a\":\"" + a.BluetoothAddress + "\",\"r\":" + a.RawSignalStrengthInDBm + ",\"at\":" + (int)a.AdvertisementType + ",\"t\":" + ((DateTime.UtcNow - t0).TotalSeconds).ToString("0.0", System.Globalization.CultureInfo.InvariantCulture));
        sb.Append(",\"n\":\"" + Esc(ad.LocalName) + "\",\"mf\":[");
        bool f = true; foreach (var m in ad.ManufacturerData) { if (!f) sb.Append(","); f = false; sb.Append("{\"c\":" + m.CompanyId + ",\"d\":\"" + Hex(m.Data) + "\"}"); }
        sb.Append("],\"ds\":["); f = true; foreach (var d in ad.DataSections) { if (!f) sb.Append(","); f = false; sb.Append("{\"t\":" + d.DataType + ",\"d\":\"" + Hex(d.Data) + "\"}"); }
        sb.Append("],\"u\":["); f = true; foreach (var u in ad.ServiceUuids) { if (!f) sb.Append(","); f = false; sb.Append("\"" + u.ToString() + "\""); }
        sb.Append("]}");
        lock (lk) lines.Add(sb.ToString());
      } catch { }
    };
    w.Stopped += (s, a) => { try { lock (lk) lines.Add("{\"k\":\"stopped\",\"e\":\"" + a.Error + "\"}"); } catch { } };
    DeviceWatcher dw = null;
    try {
      dw = DeviceInformation.CreateWatcher(BluetoothDevice.GetDeviceSelectorFromPairingState(false));
      dw.Added += (s, i) => { try { lock (lk) lines.Add("{\"k\":\"classic\",\"n\":\"" + Esc(i.Name) + "\"}"); } catch { } };
      dw.Start();
    } catch { dw = null; }
    w.Start();
    Thread.Sleep(seconds * 1000);
    try { w.Stop(); } catch { }
    try { if (dw != null) dw.Stop(); } catch { }
    lock (lk) return new List<string>(lines);
  }
}
