# KARANTİNA-4 🚀

Yerel ağda (LAN / Wi-Fi) tarayıcı üzerinden oynanan, **4 kişiye özel dengelenmiş** gerçek zamanlı *Hain Kim* (sosyal çıkarım, gizli enfeksiyon ve sabotaj) web oyunu.

Harici hiçbir `npm` paketi gerektirmez; saf **Node.js** (HTTP + RFC-6455 WebSocket) ve **HTML5 Canvas** ile çalışır. Hem bilgisayar (`WASD` + klavye/fare) hem de telefon/tablet (dokunmatik sanal joystick + aksiyon butonları) uyumludur.

## Özellikler

- **4 Kişilik Özel Denge (3 Masum vs 1 Hain):** Erken ölüm ve oyunu izleme sıkıcılığı yoktur.
- **Gizli Enfeksiyon & Revir Arındırma:** Hain masumları fark ettirmeden enfekte eder (12 sn kuluçka). Masumlar Revir'deki Biyo-Tarayıcı ile durumlarını kontrol edip arınabilir (38 sn istasyon şarj süresi).
- **Gizli Virüs & Kriz Sabotajları:** Odalardaki terminallere kurulan gizli virüsler, Elektrik Kesintisi (görüş daralması + kamera kararması) ve Reaktör Aşırı Yüklemesi.
- **Dedektiflik Araçları:** 4'lü canlı Güvenlik Kamerası (CCTV), Navigasyon koridor hareket & gecikmeli biyo-iz sensör kayıtları, sıcak havalandırma izleri ve ayak izleri.
- **Karantina Oylama Sistemi:** Yanlış kişi oylanırsa oyundan elenmez; **45 sn Merkez Karantina Kapsülüne** kilitlenir ve Sabotaj Barı **+%25** ilerler. 2 yanlış oylamada Hain kazanır.
- **Test Botları:** Lobide tek başına veya eksik kişiyle denemek için yapay zeka bot ekleme desteği.

## Kurulum ve Çalıştırma

Bilgisayarınızda [Node.js](https://nodejs.org/) kurulu olması yeterlidir:

```bash
node server.js
```

Windows'ta doğrudan `BASLAT.bat` dosyasına çift tıklayarak da başlatabilirsiniz.

Sunucu açıldığında ekranda yerel ağ adresiniz görünür (ör. `http://192.168.1.X:3000`). Aynı Wi-Fi ağındaki 4 oyuncu telefon veya bilgisayar tarayıcısından bu adrese girerek hemen oynayabilir.
