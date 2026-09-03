from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import subprocess, os
root=Path(r"D:\work\智能带货平台\demo")
cover=root/'assets'/'covers'; visuals=root/'assets'/'visuals'; videos=root/'assets'/'videos'
cover.mkdir(parents=True,exist_ok=True); visuals.mkdir(parents=True,exist_ok=True); videos.mkdir(parents=True,exist_ok=True)
products = [
('diaper-air','超薄透气纸尿裤·升级款','母婴亲子 / 纸尿裤','0.2cm轻薄芯体 · 瞬吸干爽','diaper','#59b7a0','#e7f8f2'),
('diaper-pants','成长裤组合装·标准款','母婴亲子 / 拉拉裤','弹力腰围 · 学步期轻松穿脱','diaper','#f39b72','#fff0e8'),
('bottle','宽口径防胀气奶瓶','母婴亲子 / 奶瓶','宽口径易清洗 · 防胀气导流','bottle','#79a8e8','#eaf2ff'),
('stroller','轻量折叠婴儿推车','母婴亲子 / 推车','一键折叠 · 双向换向 · 加长遮阳','stroller','#9b83db','#f2edff'),
('serum','早C晚A焕亮精华','美妆个护 / 精华','早间抗氧提亮 · 晚间温和修护','serum','#e08ba5','#fff0f4'),
('sunscreen','夏日冰感防晒喷雾','美妆个护 / 防晒','细雾速干 · 户外补涂方便','sunscreen','#f0ae4e','#fff7e6'),
('coffee','冷萃浓香咖啡液','食品饮料 / 咖啡','低温慢萃锁香 · 兑奶兑气泡水','coffee','#a8734a','#f7eee8'),
('nuts','每日坚果混合装','食品饮料 / 坚果','巴旦木腰果核桃 · 独立小袋','nuts','#d29547','#fff4df'),
('headphones','降噪蓝牙耳机 Pro','数码家电 / 耳机','通勤级主动降噪 · 双设备连接','headphones','#6378d9','#edf0ff'),
('camera','便携 vlog 补光相机','数码家电 / 相机','柔光补光 · 日常记录与直播','camera','#5d9caa','#e9f8fb'),
('cat-food','高蛋白鲜肉猫粮','宠物生活 / 猫粮','鲜肉配方 · 高蛋白低敏 · 适口颗粒','cat','#e18c5e','#fff0e9'),
('dog-leash','反光防爆冲狗狗牵引绳','宠物生活 / 牵引','加宽胸背减压 · 夜间反光更安全','dog','#50a788','#e8f8f1'),
('yoga','家用防滑瑜伽垫','运动户外 / 瑜伽','加厚回弹 · 双面防滑 · 不易卷边','yoga','#9a72c1','#f5ecff'),
('dumbbell','可调节哑铃组合','运动户外 / 力量训练','多档重量 · 稳固防滑 · 家庭训练','dumbbell','#65777e','#edf3f4'),
('juice','便携榨汁杯 2.0','家居日用 / 榨汁杯','充电便携 · 45秒鲜榨 · 可拆洗','juice','#5fb57d','#eaf8ed'),
('neck-massager','多效舒缓护颈仪','个护健康 / 按摩器','热敷加脉冲 · 久坐颈肩放松','neck','#6d91d7','#ecf2ff')]

def esc(s): return s.replace('&','&amp;').replace('<','&lt;').replace('>','&gt;').replace('"','&quot;')
def icon(k,fg):
 if k=='diaper': return f'<path d="M210 270Q300 205 390 270L365 420Q300 470 235 420Z" fill="white"/><path d="M250 300Q300 270 350 300L340 390Q300 420 260 390Z" fill="#b8e9dc"/><circle cx="300" cy="340" r="22" fill="{fg}"/><path d="M285 340h30M300 325v30" stroke="white" stroke-width="8" stroke-linecap="round"/>'
 if k=='bottle': return f'<path d="M265 205h70v38h-70zM250 242h100v190q-50 48-100 0z" fill="white"/><path d="M268 195q32-28 64 0v22h-64z" fill="#8bc3ff"/><path d="M270 310h60M270 340h60" stroke="{fg}" stroke-width="10" stroke-linecap="round"/>'
 if k=='stroller': return f'<path d="M225 225h130l-25 120H255z" fill="white"/><path d="M235 225l-45-100M190 125h65" stroke="white" stroke-width="15" stroke-linecap="round"/><circle cx="255" cy="395" r="25" fill="none" stroke="white" stroke-width="14"/><circle cx="360" cy="395" r="25" fill="none" stroke="white" stroke-width="14"/>'
 if k=='serum': return f'<path d="M270 195h60v45h-60z" fill="white"/><path d="M240 235h120l-15 205H255z" fill="#ffd7e2"/><path d="M270 300h60M270 330h60" stroke="{fg}" stroke-width="9" stroke-linecap="round"/><circle cx="300" cy="270" r="15" fill="{fg}"/>'
 if k=='sunscreen': return f'<path d="M255 205h90v60h-90z" fill="white"/><path d="M240 250h120l-15 185H255z" fill="#ffe3a2"/><path d="M270 310h60M270 340h60" stroke="#d4932b" stroke-width="9" stroke-linecap="round"/><circle cx="300" cy="385" r="22" fill="{fg}"/>'
 if k=='coffee': return f'<path d="M245 235h110l-12 165q-43 40-86 0z" fill="#f2d1a8"/><path d="M268 200h65v45h-65z" fill="#6d4630"/><path d="M270 285h60M270 320h60" stroke="{fg}" stroke-width="10" stroke-linecap="round"/><path d="M275 180q-15-25 5-45M315 180q-15-25 5-45" stroke="white" stroke-width="8" stroke-linecap="round" opacity=".7"/>'
 if k=='nuts': return f'<path d="M220 210h160l-20 220H240z" fill="#f8d48f"/><path d="M260 285q40-40 80 0" fill="none" stroke="{fg}" stroke-width="12"/><ellipse cx="278" cy="350" rx="24" ry="15" fill="#bd7a35"/><ellipse cx="325" cy="380" rx="24" ry="15" fill="#a5682e"/><circle cx="300" cy="250" r="18" fill="{fg}"/>'
 if k=='headphones': return f'<path d="M210 340v-50q0-95 90-95t90 95v50" fill="none" stroke="white" stroke-width="22" stroke-linecap="round"/><rect x="200" y="320" width="45" height="90" rx="18" fill="white"/><rect x="355" y="320" width="45" height="90" rx="18" fill="white"/><circle cx="300" cy="290" r="30" fill="#b7c3ff"/>'
 if k=='camera': return f'<rect x="205" y="245" width="190" height="145" rx="25" fill="white"/><path d="M245 245l20-35h70l20 35" fill="white"/><circle cx="300" cy="318" r="50" fill="#a7e0e6" stroke="#3d7784" stroke-width="12"/><circle cx="300" cy="318" r="20" fill="#3d7784"/><circle cx="355" cy="275" r="10" fill="{fg}"/>'
 if k=='cat': return f'<path d="M240 285l25-45 35 30 35-30 25 45v90q-60 55-120 0z" fill="white"/><circle cx="275" cy="325" r="8" fill="{fg}"/><circle cx="325" cy="325" r="8" fill="{fg}"/><path d="M285 360q15 12 30 0" fill="none" stroke="{fg}" stroke-width="7" stroke-linecap="round"/><path d="M240 375l-35 20M360 375l35 20" stroke="white" stroke-width="10" stroke-linecap="round"/>'
 if k=='dog': return f'<path d="M235 275q65-65 130 0v115q-65 45-130 0z" fill="white"/><path d="M245 280l-25-45M355 280l25-45" stroke="white" stroke-width="20" stroke-linecap="round"/><circle cx="275" cy="325" r="8" fill="#1c3b34"/><circle cx="325" cy="325" r="8" fill="#1c3b34"/><path d="M290 360h20" stroke="#1c3b34" stroke-width="8" stroke-linecap="round"/><path d="M355 390q50 30 70 80" fill="none" stroke="#f0c85b" stroke-width="10"/>'
 if k=='yoga': return f'<rect x="170" y="350" width="260" height="35" rx="17" fill="#d0a8ee"/><circle cx="290" cy="250" r="25" fill="white"/><path d="M290 280l-40 60 40 20 60-60M250 340l-55 50M290 360l35 45" fill="none" stroke="white" stroke-width="18" stroke-linecap="round"/>'
 if k=='dumbbell': return f'<rect x="260" y="275" width="80" height="25" rx="12" fill="#b7c4c8"/><rect x="220" y="230" width="35" height="115" rx="12" fill="white"/><rect x="345" y="230" width="35" height="115" rx="12" fill="white"/><rect x="195" y="250" width="20" height="75" rx="8" fill="white"/><rect x="385" y="250" width="20" height="75" rx="8" fill="white"/>'
 if k=='juice': return f'<path d="M245 190h110v40H245z" fill="#d8f5dc"/><path d="M235 230h130l-20 190q-45 35-90 0z" fill="white" opacity=".95"/><path d="M270 290h60M270 325h60" stroke="{fg}" stroke-width="9" stroke-linecap="round"/><circle cx="300" cy="375" r="22" fill="#d8f5dc"/>'
 if k=='neck': return f'<path d="M250 230q50-50 100 0l35 95q-85 55-170 0z" fill="white"/><path d="M250 230q50 45 100 0" fill="none" stroke="#d8e4ff" stroke-width="12"/><circle cx="270" cy="330" r="10" fill="{fg}"/><circle cx="330" cy="330" r="10" fill="{fg}"/>'
 return ''

def svg(p,v):
 id,name,sub,tag,k,accent,soft=p; kinds=[('产品特写','清晰看材质与细节'),('真实场景','展示使用方式与体验'),('功能演示','聚焦核心卖点'),('种草分享','适合短视频封面')]; vt,vs=kinds[v]
 return f'''<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="{soft}"/><stop offset="1" stop-color="#fff"/></linearGradient><filter id="s"><feDropShadow dx="0" dy="16" stdDeviation="18" flood-color="#18372d" flood-opacity=".12"/></filter></defs><rect width="900" height="1200" fill="url(#g)"/><circle cx="750" cy="170" r="170" fill="{accent}" opacity=".12"/><circle cx="150" cy="1030" r="230" fill="{accent}" opacity=".08"/><path d="M70 110h760" stroke="{accent}" stroke-width="3" opacity=".4"/><text x="70" y="85" font-size="25" font-family="Microsoft YaHei,Arial" fill="{accent}" font-weight="700">智带 · 精准素材</text><text x="70" y="190" font-size="44" font-family="Microsoft YaHei,Arial" fill="#173a31" font-weight="800">{esc(vt)}</text><text x="70" y="232" font-size="24" font-family="Microsoft YaHei,Arial" fill="#617d73">{esc(vs)}</text><g filter="url(#s)"><rect x="145" y="300" width="610" height="515" rx="45" fill="{accent}"/><rect x="175" y="330" width="550" height="455" rx="32" fill="#fff" opacity=".18"/>{icon(k,accent)}</g><text x="70" y="915" font-size="34" font-family="Microsoft YaHei,Arial" fill="#173a31" font-weight="800">{esc(name)}</text><text x="70" y="970" font-size="25" font-family="Microsoft YaHei,Arial" fill="#617d73">{esc(sub)}</text><text x="70" y="1030" font-size="22" font-family="Microsoft YaHei,Arial" fill="{accent}">{esc(tag)}</text><rect x="70" y="1080" width="760" height="3" fill="{accent}" opacity=".35"/><text x="70" y="1130" font-size="19" font-family="Microsoft YaHei,Arial" fill="#89a098">临时演示素材 · 可点击预览</text></svg>'''
for p in products:
 for v in range(4): (visuals/f'{p[0]}-{v+1}.svg').write_text(svg(p,v),encoding='utf-8')
# convert SVG to PNG with PIL-compatible browser-free fallback via SVG image embedded not possible; use ImageMagick unavailable. Keep SVG as local cover and use it in img.
# Build mp4s from a generated PNG raster using Pillow (simplified rendering: gradient, product label, colored icon placeholder).
try: font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',38); small=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',22)
except: font=ImageFont.load_default(); small=font
for p in products:
 id,name,sub,tag,k,accent,soft=p
 ac=tuple(int(accent[i:i+2],16) for i in (1,3,5)); sf=tuple(int(soft[i:i+2],16) for i in (1,3,5))
 for v in range(4):
  im=Image.new('RGB',(720,960),sf); d=ImageDraw.Draw(im); d.ellipse((540,-30,800,230),fill=tuple(min(255,x+20) for x in sf)); d.rounded_rectangle((110,230,610,650),radius=35,fill=ac); d.rounded_rectangle((140,260,580,620),radius=24,fill=tuple(min(255,int(x*.92+255*.08)) for x in ac)); d.text((48,65),'智带 · 精准素材',font=small,fill=ac); labels=['产品特写','真实场景','功能演示','种草分享']; d.text((48,125),labels[v],font=font,fill=(23,58,49)); d.text((48,695),name,font=font,fill=(23,58,49)); d.text((48,755),sub,font=small,fill=(97,125,115)); d.text((48,800),tag,font=small,fill=ac); d.text((48,875),'临时演示素材 · 可点击预览',font=small,fill=(137,160,152)); png=visuals/f'{id}-{v+1}.png'; im.save(png)
  out=videos/f'{id}-{v+1}.mp4'; src=visuals/f'{id}-{v+1}.png'; subprocess.run([r'C:\Users\小刘LLL\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-8.1.1-full_build\bin\ffmpeg.exe','-y','-loglevel','error','-loop','1','-i',str(src),'-t','5','-r','20','-vf','scale=540:720,format=yuv420p','-an','-c:v','libx264','-preset','ultrafast','-movflags','+faststart',str(out)],check=True)
print('assets ready',len(list(visuals.glob('*.png'))),len(list(videos.glob('*.mp4'))))
