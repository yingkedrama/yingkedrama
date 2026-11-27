"""Generate editable SVG design boards. Standard library only; no application code."""

import base64
import html
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TOKENS = json.loads((ROOT / "tokens.json").read_text())
A, M = TOKENS["admin"], TOKENS["app"]
DRAMAS = [
    ("night", "长夜微光", "都市 · 悬疑", "36 集"),
    ("heart", "偏偏心动", "都市 · 甜宠", "48 集"),
    ("return", "重逢时分", "情感 · 治愈", "32 集"),
    ("spring", "春日来信", "青春 · 成长", "24 集"),
    ("wind", "归途有风", "都市 · 励志", "40 集"),
    ("sea", "她从海上来", "悬疑 · 奇遇", "30 集"),
]
SCREENS = []


def esc(value):
    return html.escape(str(value), quote=True)


class Board:
    def __init__(self, key, title, mobile=False):
        self.key, self.title, self.mobile = key, title, mobile
        self.w, self.h = (393, 852) if mobile else (1440, 1000)
        self.c = M if mobile else A
        self.parts = []
        self.defs = []
        self.rect(0, 0, self.w, self.h, self.c["bg"], r=0)

    def rect(self, x, y, w, h, fill, r=12, stroke=None, opacity=1):
        self.parts.append(
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" '
            f'fill="{fill}" opacity="{opacity}"'
            + (f' stroke="{stroke}"' if stroke else "") + "/>"
        )

    def line(self, x, y, x2, y2, color=None, width=1):
        self.parts.append(f'<path d="M{x} {y} L{x2} {y2}" fill="none" stroke="{color or self.c["border"]}" stroke-width="{width}"/>')

    def tx(self, x, y, value, size=14, color=None, weight=400, anchor="start"):
        for i, line in enumerate(str(value).split("\n")):
            self.parts.append(
                f'<text x="{x}" y="{y + i * (size * 1.55)}" '
                f'font-size="{size}" fill="{color or self.c["text"]}" '
                f'font-weight="{weight}" text-anchor="{anchor}">{esc(line)}</text>'
            )

    def icon(self, name, x, y, size=20, color=None):
        raw = (ROOT / "assets/icons" / (name + ".svg")).read_text()
        raw = re.sub(r'<svg[^>]*>', '', raw).replace('</svg>', '')
        raw = raw.replace('currentColor', color or self.c['secondary'])
        self.parts.append(f'<g transform="translate({x} {y}) scale({size / 24})" fill="none" stroke="{color or self.c["secondary"]}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{raw}</g>')

    def link(self, x, y, w, h, target, label):
        self.parts.append(f'<a href="../index.html#{esc(target)}" target="_top" aria-label="{esc(label)}"><rect x="{x}" y="{y}" width="{w}" height="{h}" fill="transparent"/></a>')

    def btn(self, x, y, label, w=128, primary=True, target=None, h=40, disabled=False):
        fill = self.c['raised'] if disabled else self.c['brand'] if primary else self.c['surface']
        color = self.c['secondary'] if disabled else self.c['onBrand'] if primary else self.c['text']
        self.rect(x, y, w, h, fill, 12 if self.mobile else 8, None if primary else self.c['border'])
        self.tx(x+w/2, y+h/2+5, label, 14, color, 600, 'middle')
        if target and not disabled:
            self.link(x,y,w,h,target,label)

    def field(self,x,y,label,value,w=320,multiline=False):
        self.tx(x,y,label,13,weight=500)
        self.rect(x,y+14,w,88 if multiline else 44,self.c['surface'],8,self.c['border'])
        self.tx(x+14,y+42,value,14,self.c['secondary'])

    def badge(self,x,y,label,tone='success',w=None):
        w = w or len(label)*12+20
        self.rect(x,y,w,26,A.get(tone+'Soft',A['raised']),6)
        self.tx(x+w/2,y+18,label,12,A.get(tone,A['secondary']),500,'middle')

    def photo(self,key,x,y,w,h,r=12):
        uid=f'clip{len(self.defs)}'
        self.defs.append(f'<clipPath id="{uid}"><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}"/></clipPath>')
        data=base64.b64encode((ROOT/'assets'/f'{key}.jpg').read_bytes()).decode()
        self.parts.append(f'<image x="{x}" y="{y}" width="{w}" height="{h}" preserveAspectRatio="xMidYMid slice" clip-path="url(#{uid})" href="data:image/jpeg;base64,{data}"/>')

    def gradient(self,x,y,w,h,bottom=.96,r=0):
        uid=f'grad{len(self.defs)}'
        self.defs.append(f'<linearGradient id="{uid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0B0D12" stop-opacity="0"/><stop offset=".40" stop-color="#0B0D12" stop-opacity=".12"/><stop offset="1" stop-color="#0B0D12" stop-opacity="{bottom}"/></linearGradient>')
        self.rect(x,y,w,h,f'url(#{uid})',r)

    def card(self,x,y,w,h,title=None):
        self.rect(x,y,w,h,self.c['surface'],16,None if self.mobile else self.c['border'])
        if title:self.tx(x+24,y+36,title,17,weight=600)

    def poster(self,data,x,y,w=110,h=154,target='app-detail'):
        key,title,meta,total=data
        self.photo(key,x,y,w,h,10)
        self.gradient(x,y,w,h,.72,10)
        self.tx(x+8,y+h-10,total,11,'#FFFFFF')
        self.tx(x,y+h+22,title,14,weight=600)
        self.tx(x,y+h+42,meta,11,self.c['secondary'])
        self.link(x,y,w,h+44,target,title)

    def save(self,description):
        svg=(f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.w}" height="{self.h}" viewBox="0 0 {self.w} {self.h}" role="img" aria-labelledby="title desc">'
             f'<title id="title">{esc(self.title)}</title><desc id="desc">{esc(description)}</desc>'
             '<defs>'+''.join(self.defs)+'</defs>'
             '<g font-family="Noto Sans SC, PingFang SC, Microsoft YaHei, sans-serif">'+''.join(self.parts)+'</g></svg>')
        (ROOT/'screens'/f'{self.key}.svg').write_text(svg)
        SCREENS.append({'id':self.key,'title':self.title,'group':'App' if self.mobile else 'Admin','width':self.w,'height':self.h,'description':description})


NAV=[('house','工作台','admin-overview'),('clapperboard','剧集管理','admin-library'),('cloud-upload','上传与处理','admin-upload'),('clipboard-check','验收发布','admin-review'),('images','运营资源','admin-operations'),('file-video','素材库','admin-assets'),('chart-no-axes-combined','数据分析','admin-analytics'),('users-round','账号与权限','admin-accounts')]


def admin(key,title,subtitle,active=None):
    b=Board(key,title)
    b.rect(0,0,224,1000,A['surface'],0)
    b.line(224,0,224,1000)
    b.rect(24,24,40,40,A['brand'],12)
    b.icon('play',34,34,20,'#FFFFFF')
    b.tx(76,44,'映刻',23,weight=700)
    b.tx(76,62,'运营管理平台',10,A['secondary'])
    b.tx(28,115,'内容工作区',11,A['secondary'],600)
    for i,(ico,label,target) in enumerate(NAV):
        y=138+i*56; selected=target==(active or key)
        if selected:b.rect(16,y,192,44,A['brandSoft'],8)
        color=A['brand'] if selected else A['secondary']
        b.icon(ico,30,y+12,20,color)
        b.tx(62,y+28,label,14,color,600 if selected else 400)
        if label=='验收发布':
            b.rect(168,y+12,24,22,A['brandSoft'],6);b.tx(180,y+28,'8',11,A['brand'],600,'middle')
        b.link(16,y,192,44,target,label)
    b.card(16,778,192,104)
    b.tx(32,808,'内容发布须知',13,weight=600)
    b.tx(32,834,'上传完成后需先验收，',12,A['secondary'])
    b.tx(32,854,'确认无误再发布。',12,A['secondary'])
    b.line(16,918,208,918)
    b.rect(28,942,32,32,A['brandSoft'],16)
    b.tx(44,964,'管',14,A['brand'],600,'middle')
    b.tx(72,955,'系统管理员',13,weight=600)
    b.tx(72,975,'全部管理权限',11,A['secondary'])
    b.icon('log-out',180,948,18)
    b.link(172,936,36,44,'admin-login','退出登录')
    b.rect(225,0,1215,72,A['surface'],0)
    b.line(224,72,1440,72)
    b.tx(264,43,'内容工作区',13,A['secondary'])
    b.icon('chevron-right',348,28,16)
    b.tx(376,43,title,13,weight=500)
    b.rect(1136,22,76,28,A['raised'],6)
    b.tx(1174,41,'演示数据',11,A['secondary'],400,'middle')
    b.icon('bell',1240,26,20)
    b.line(1280,24,1280,48)
    b.tx(1300,43,'管理员',13)
    b.icon('chevron-down',1374,28,16)
    b.tx(264,134,title,28,weight=700)
    b.tx(264,166,subtitle,14,A['secondary'])
    return b


def table_head(b,y,labels,positions):
    b.rect(288,y,1088,44,A['bg'],8)
    for label,x in zip(labels,positions):b.tx(x,y+28,label,12,A['secondary'],500)


def overview():
    b=admin('admin-overview','工作台','把好故事带给更多观众，从今天的待办开始。')
    b.btn(1248,112,'＋ 新建剧目',152,target='admin-library')
    for i,(label,num,desc,ico) in enumerate([('已发布剧目','128','本周新增 12 部','clapperboard'),('今日播放','86,492','较昨日 +12.8%','play'),('待验收分集','8','等待内容验收','clipboard-check'),('处理中','12','2 项需要关注','cloud-upload')]):
        x=264+i*288;b.card(x,202,272,144)
        b.tx(x+24,234,label,13,A['secondary']);b.icon(ico,x+224,218,20)
        b.tx(x+24,282,num,32,weight=700);b.tx(x+24,322,desc,12,A['success'] if i==1 else A['secondary'])
    b.card(264,370,744,322,'内容待办')
    b.tx(980,406,'查看全部',12,A['brand'],500,'end');b.link(892,380,92,40,'admin-review','查看待验收内容')
    for i,(title,desc,tag,tone,target) in enumerate([('长夜微光 · 第 29—36 集','成片处理完成，等待画面与声音验收','待验收','warning','admin-review'),('春日来信 · 第 12 集','原片读取失败，请检查后重新上传','处理失败','danger','admin-upload'),('首页轮播 · 今晚好剧','今日 20:00 开始展示，检查跳转与封面','即将生效','info','admin-operations')]):
        y=438+i*78;b.icon(['clipboard-check','circle-alert','images'][i],288,y+8,20)
        b.tx(324,y+12,title,14,weight=500);b.tx(324,y+36,desc,12,A['secondary']);b.badge(878,y,tag,tone,100)
        b.link(288,y-10,696,62,target,title)
        if i<2:b.line(288,y+52,984,y+52)
    b.card(1032,370,368,322,'快捷操作')
    for i,(ico,label,desc,target) in enumerate([('cloud-upload','上传剧集','选择原片，批量匹配集号','admin-upload'),('images','配置首页轮播','更新观众第一眼看到的故事','admin-operations'),('users-round','管理运营账号','按工作职责分配操作权限','admin-accounts')]):
        y=436+i*76;b.rect(1056,y,40,40,A['brandSoft'],10);b.icon(ico,1066,y+10,20,A['brand']);b.tx(1112,y+14,label,14,weight=500);b.tx(1112,y+36,desc,12,A['secondary']);b.icon('chevron-right',1352,y+10,18);b.link(1056,y,320,56,target,label)
    b.card(264,716,1136,238,'最近发布')
    for i,data in enumerate(DRAMAS[:4]):
        x=288+i*278;b.photo(data[0],x,776,76,116,8);b.tx(x+92,799,data[1],15,weight=600);b.tx(x+92,825,data[2],12,A['secondary']);b.tx(x+92,849,data[3]+' · 已完结',12,A['secondary']);b.badge(x+92,870,'已发布','success',70)
    b.save('工作台：关键数据、验收待办、失败任务与常用入口。数据均为示意。')


def library():
    b=admin('admin-library','剧集管理','管理剧目资料与分集，内容验收通过后才能对外发布。')
    b.btn(1256,112,'＋ 新建剧目',144,target='admin-upload')
    b.card(264,202,1136,752)
    for i,(label,count) in enumerate([('全部剧目','156'),('已发布','128'),('待验收','8'),('草稿','16'),('已下架','4')]):
        x=288+i*142;b.tx(x,239,label+'  '+count,14,A['brand'] if i==0 else A['secondary'],600 if i==0 else 400)
    b.line(288,256,1376,256);b.line(288,256,382,256,A['brand'],3)
    b.rect(288,280,410,42,A['surface'],8,A['border']);b.icon('search',302,292,18);b.tx(330,307,'搜索剧名 / 剧目编号',13,A['secondary'])
    b.btn(714,280,'全部题材⌄',156,False);b.btn(886,280,'最近更新⌄',156,False)
    table_head(b,346,['剧目','内容状态','分集进度','负责人','最近更新','操作'],[308,650,798,982,1104,1288])
    status=[('已发布','success','36 / 36 集'),('已发布','success','48 / 48 集'),('待验收','warning','32 / 32 集'),('处理中','info','18 / 24 集'),('草稿','neutral','0 / 40 集'),('已下架','neutral','30 / 30 集')]
    for i,data in enumerate(DRAMAS):
        y=402+i*76;b.photo(data[0],308,y,38,56,6);b.tx(360,y+20,data[1],14,weight=600);b.tx(360,y+44,data[2]+' · YK00'+str(i+1),11,A['secondary']);s,tone,ep=status[i];b.badge(650,y+14,s,tone,76);b.tx(798,y+32,ep,13);b.tx(982,y+32,['林晓','周宁','林晓','周宁','林晓','林晓'][i],13);b.tx(1104,y+24,'10-26 14:20',12,A['secondary']);b.tx(1288,y+32,'管理',13,A['brand'],600);b.link(1268,y,90,60,'admin-review' if i==2 else 'admin-upload','管理'+data[1]);b.line(288,y+68,1376,y+68)
    b.tx(288,926,'共 156 部剧目 · 每页 6 条',12,A['secondary']);b.btn(1176,902,'上一页',88,False);b.btn(1280,902,'下一页',88,False)
    b.save('剧目列表：搜索、内容状态、负责人、分集准备进度。创建与管理入口展示设计流程。')


def upload():
    b=admin('admin-upload','上传与处理','先确认剧目与集号，再上传原片；处理完成后进入验收。')
    b.btn(1272,112,'查看验收',128,False,'admin-review')
    for i,(n,label) in enumerate([('01','选择剧目'),('02','上传原片'),('03','处理成片'),('04','验收发布')]):
        x=264+i*288;b.rect(x,202,272,64,A['brandSoft'] if i==1 else A['surface'],12,A['border']);b.tx(x+20,241,n,18,A['brand'] if i==1 else A['secondary'],700);b.tx(x+64,241,label,14,A['brand'] if i==1 else A['secondary'],500)
    b.card(264,290,736,278)
    b.tx(288,326,'上传到：长夜微光',17,weight=600);b.tx(288,352,'都市 · 悬疑   /   共 36 集   /   林晓负责',12,A['secondary'])
    b.rect(288,376,688,164,A['bg'],12,A['border']);b.icon('cloud-upload',611,396,32,A['brand']);b.tx(632,455,'拖入原片，或点击选择文件',16,weight=600,anchor='middle');b.tx(632,483,'支持 MP4 / MOV；可一次选择多个分集',12,A['secondary'],anchor='middle');b.btn(576,499,'选择原片',112,target='admin-upload')
    b.card(1024,290,376,278,'上传前检查')
    for i,label in enumerate(['文件名建议包含集号，例如 001.mp4','上传后检查自动匹配的集号','同集新版本不会直接替换已发布内容','请确认拥有内容与音乐的使用授权']):
        b.icon('check',1048,350+i*44,16,A['success']);b.tx(1076,364+i*44,label,12,A['secondary'])
    b.card(264,592,1136,362,'本次上传 · 4 个文件')
    b.tx(1376,628,'上传进行中，请保持页面打开',12,A['secondary'],anchor='end')
    table_head(b,650,['文件 / 分集','上传状态','处理状态','操作'],[308,752,1000,1268])
    data=[('029.mp4','第 29 集 · 186 MB','上传完成','待验收','success'),('030.mp4','第 30 集 · 204 MB','上传完成','处理中 62%','info'),('031.mp4','第 31 集 · 192 MB','上传中 74%','等待上传','neutral'),('032.mp4','第 32 集 · 0 MB','上传失败','未开始','danger')]
    for i,(file,sub,up,process,tone) in enumerate(data):
        y=708+i*55;b.icon('file-video',308,y,20);b.tx(344,y+8,file,13,weight=500);b.tx(344,y+29,sub,11,A['secondary']);b.tx(752,y+16,up,12,A['danger'] if i==3 else A['secondary']);b.badge(1000,y-2,process,tone,108);b.tx(1268,y+16,'重试' if i==3 else '预览' if i==0 else '详情',12,A['brand']);b.link(1250,y-8,100,42,'admin-review' if i==0 else 'admin-upload','文件操作')
        if i==2:b.rect(752,y+26,172,4,A['raised'],2);b.rect(752,y+26,127,4,A['brand'],2)
    b.save('上传与处理：批量匹配、分离上传和处理状态、失败重试；上传并不代表发布。')


def review():
    b=admin('admin-review','验收发布','逐集检查画面、声音和字幕，确认后再发布给观众。')
    b.btn(1128,112,'退回修改',120,False,'admin-upload');b.btn(1264,112,'确认并发布',136,target='admin-publish-confirm')
    b.card(264,202,286,752,'待验收分集')
    b.tx(288,267,'长夜微光 · 8 集待验收',13,A['secondary'])
    for i in range(8):
        y=292+i*66
        if i==0:b.rect(280,y,254,58,A['brandSoft'],8)
        b.icon('play',296,y+18,20,A['brand'] if i==0 else A['secondary']);b.tx(332,y+25,f'第 {i+29} 集',14,weight=600);b.tx(332,y+46,'02:18 · 成片已就绪',11,A['secondary']);b.icon('chevron-right',502,y+20,16)
    b.card(574,202,826,752)
    b.tx(598,240,'长夜微光 · 第 29 集',18,weight=600);b.badge(1260,218,'待验收','warning',104)
    b.rect(598,264,420,530,M['bg'],12);b.photo('night',660,264,296,530,0);b.gradient(660,264,296,530,.7)
    b.rect(774,494,64,64,'#FFFFFF',32,opacity=.9);b.icon('play',794,514,24,M['bg']);b.tx(808,732,'“这一次，我不会再错过你。”',14,'#FFFFFF',500,'middle')
    b.rect(618,762,380,3,'#667085',1);b.rect(618,762,162,3,M['brand'],1);b.tx(618,784,'00:58 / 02:18',10,'#FFFFFF');b.icon('maximize',978,774,14,'#FFFFFF')
    b.tx(1042,287,'验收清单',15,weight=600)
    for i,label in enumerate(['画面清晰、方向正确','集号与剧情顺序正确','人声、配乐无异常','字幕完整、无明显遮挡']):
        y=314+i*52;b.rect(1042,y,18,18,A['brand'],4);b.icon('check',1044,y+2,14,'#FFFFFF');b.tx(1072,y+14,label,12)
    b.tx(1042,554,'成片信息',15,weight=600)
    b.tx(1042,586,'时长     02:18\n画幅     竖屏 9:16\n清晰度   720p\n上传者   林晓',12,A['secondary'])
    b.field(598,834,'验收备注','画面、音频与字幕检查通过',778)
    b.save('验收工作台：分集队列、私有预览、逐项检查和发布前确认。发布权限单独授予。')

    # A separate design state makes the final action reviewable without a real mutation.
    b.key='admin-publish-confirm';b.title='确认发布 · 对话框'
    b.rect(0,0,1440,1000,'#101828',0,opacity=.46)
    b.card(468,278,504,420)
    b.rect(500,310,48,48,A['brandSoft'],24);b.icon('clipboard-check',512,322,24,A['brand']);b.tx(500,398,'确认发布第 29 集？',23,weight=700)
    b.tx(500,438,'发布后，观众可以在 App 中看到并播放本集。',14,A['secondary'])
    b.rect(500,464,440,106,A['bg'],10);b.tx(520,495,'长夜微光 · 第 29 集',15,weight=600);b.tx(520,526,'当前版本：V2   /   时长：02:18',13,A['secondary']);b.tx(520,550,'验收清单 4 / 4 项已确认',12,A['success'])
    b.tx(500,600,'仅发布所选分集，不影响其他待验收内容。',12,A['secondary'])
    b.btn(652,626,'取消',104,False,'admin-review');b.btn(772,626,'确认发布',168,target='admin-library')
    b.save('发布确认状态。原型仅导航，不提交任何真实发布操作。')


def operations():
    b=admin('admin-operations','运营资源','安排首页轮播与推荐，让好故事出现在合适的位置。')
    b.btn(1256,112,'＋ 新建轮播',144,target='admin-operations')
    b.tx(264,220,'首页轮播',15,A['brand'],600);b.tx(384,220,'推荐位',15,A['secondary']);b.tx(504,220,'历史排期',15,A['secondary']);b.line(264,238,1400,238);b.line(264,238,328,238,A['brand'],3)
    b.card(264,262,680,692,'首页轮播 · 3 张')
    for i,data in enumerate([('night','长夜微光 · 今晚好剧','展示中','success','10-26 00:00 → 11-02 23:59'),('heart','偏偏心动 · 热门连载','待生效','info','10-27 20:00 → 11-03 23:59'),('sea','她从海上来 · 新剧预约','已停用','neutral','未设置展示时间')]):
        key,title,status,tone,timing=data;y=332+i*176;b.rect(288,y,632,156,A['surface'],12,A['border']);b.icon('grip-vertical',302,y+66,20);b.photo(key,334,y+16,148,124,8);b.tx(502,y+39,title,15,weight=600);b.badge(502,y+54,status,tone,72);b.tx(502,y+104,timing,12,A['secondary']);b.tx(502,y+130,'跳转到剧目详情    ·    顺序 0'+str(i+1),12,A['secondary']);b.icon('ellipsis',878,y+18,20)
    b.tx(288,920,'拖动可调整顺序，保存后按生效时间展示。',12,A['secondary'])
    b.card(968,262,432,692,'App 首页预览')
    b.tx(992,326,'当前选中 · 长夜微光',13,A['secondary']);b.rect(1016,354,336,462,M['bg'],24);b.photo('night',1032,370,304,316,16);b.gradient(1032,370,304,316,.98,16);b.tx(1052,592,'本周精选',12,M['brand'],600);b.tx(1052,628,'长夜微光',26,'#FFFFFF',700);b.tx(1052,658,'当秘密苏醒，谁会成为那束光？',12,'#FFFFFF');b.tx(1040,730,'继续看见，让故事发生。',17,'#FFFFFF',600);b.rect(1148,782,24,4,M['brand'],2);b.rect(1180,782,8,4,M['border'],2);b.rect(1196,782,8,4,M['border'],2)
    b.tx(992,866,'图片与跳转均需有效，',13,A['secondary']);b.tx(992,892,'关联剧目下架后不再对观众展示。',13,A['secondary']);b.btn(992,914,'保存排序',384,target='admin-operations')
    b.save('轮播资源：排序、排期、启停和 App 预览；推荐位使用同类资源编辑模式。')


def assets():
    b=admin('admin-assets','素材库','统一管理封面与运营图片，引用中的素材需先替换再归档。')
    b.btn(1256,112,'＋ 上传素材',144,target='admin-assets')
    b.card(264,202,1136,92);b.rect(288,226,392,44,A['surface'],8,A['border']);b.icon('search',302,239,18);b.tx(330,254,'搜索素材名称',13,A['secondary']);b.btn(696,226,'全部用途⌄',152,False);b.btn(864,226,'全部状态⌄',152,False);b.tx(1376,254,'共 42 项素材',13,A['secondary'],anchor='end')
    for i,data in enumerate(DRAMAS):
        x=264+(i%3)*386;y=318+(i//3)*316;b.card(x,y,364,292);b.photo(data[0],x+16,y+16,332,170,10);b.tx(x+20,y+216,data[1]+' · 竖版封面',15,weight=600);b.tx(x+20,y+244,'900 × 1200  ·  JPG  ·  林晓上传',12,A['secondary']);b.badge(x+20,y+256,'引用中','info',72);b.icon('ellipsis',x+324,y+204,20)
    b.save('图片资产列表：用途、尺寸、上传者和引用状态。展示图片均为示意。')


def accounts():
    b=admin('admin-accounts','账号与权限','按职责分配运营权限，上传内容与发布内容分别授权。')
    b.btn(1256,112,'＋ 添加运营账号',144,target='admin-accounts')
    b.card(264,202,608,752,'运营账号')
    b.rect(288,262,560,44,A['surface'],8,A['border']);b.icon('search',302,275,18);b.tx(330,290,'搜索姓名 / 登录账号',13,A['secondary'])
    for i,(name,account,status,role) in enumerate([('林晓','linxiao','正常','内容运营'),('周宁','zhouning','正常','发布运营'),('陈雨','chenyu','已禁用','内容运营')]):
        y=334+i*116
        if i==0:b.rect(280,y-10,576,104,A['brandSoft'],10)
        b.rect(300,y+4,40,40,A['raised'],20);b.tx(320,y+31,name[0],16,A['brand'],600,'middle');b.tx(356,y+22,name,15,weight=600);b.tx(356,y+46,account+' · '+role,12,A['secondary']);b.badge(732,y+10,status,'success' if i<2 else 'neutral',84);b.tx(356,y+77,'最近登录：10-26 09:30' if i<2 else '已撤销登录会话',11,A['secondary'])
    b.rect(288,754,560,164,A['bg'],12);b.icon('shield-check',308,776,24,A['brand']);b.tx(348,796,'系统管理员',15,weight=600);b.tx(308,832,'系统管理员为服务端配置的独立身份。',13,A['secondary']);b.tx(308,860,'此页面只管理运营账号，不提供管理员密码编辑。',12,A['secondary']);b.tx(308,889,'账号变更与内容操作均记录审计。',12,A['secondary'])
    b.card(896,202,504,752,'编辑权限 · 林晓')
    b.badge(1168,220,'运营账号','info',104);b.tx(920,282,'登录账号',12,A['secondary']);b.tx(920,310,'linxiao',16,weight=600);b.tx(920,354,'可执行操作',14,weight=600)
    permissions=[('上传原片与查看处理状态',True),('创建、编辑剧目与分集',True),('验收、发布与下架内容',False),('管理首页轮播',True),('上传与管理运营图片',True),('管理推荐位',False),('查看运营数据',False)]
    for i,(label,checked) in enumerate(permissions):
        y=380+i*50;b.rect(920,y,20,20,A['brand'] if checked else A['surface'],4,None if checked else A['border']);
        if checked:b.icon('check',923,y+3,14,'#FFFFFF')
        b.tx(956,y+16,label,13)
    b.rect(920,750,456,86,A['warningSoft'],10);b.icon('circle-alert',936,766,18,A['warning']);b.tx(964,781,'权限变更会撤销该账号的现有会话。',12,A['warning']);b.tx(964,807,'账号管理权限仅属于系统管理员。',12,A['warning']);b.btn(920,868,'取消',112,False,'admin-accounts');b.btn(1048,868,'保存权限',328)
    b.save('系统管理员视角：运营账号、独立权限清单及撤销会话提示。原型不保存权限。')

    b=admin('admin-permission-denied','发布权限不足','当前账号：林晓 · 内容运营','admin-review')
    b.card(264,202,1136,690);b.rect(768,338,96,96,A['brandSoft'],48);b.icon('shield-check',800,370,32,A['brand']);b.tx(832,492,'你还没有发布权限',28,weight=700,anchor='middle');b.tx(832,536,'原片上传和编辑已保留。请联系系统管理员分配发布权限，',15,A['secondary'],anchor='middle');b.tx(832,563,'或由有权限的同事完成验收发布。',15,A['secondary'],anchor='middle');b.btn(688,608,'返回上传列表',288,target='admin-upload');b.tx(832,688,'无法访问的操作不会因直接打开链接而获得授权。',12,A['secondary'],anchor='middle')
    b.save('无发布权限状态：帮助运营者继续已有工作；真实授权仍必须由 Hono 执行。')


def analytics():
    b=admin('admin-analytics','数据分析','了解内容表现，时间范围与统计口径始终可见。')
    b.btn(1112,112,'近 7 天⌄',136,False);b.btn(1264,112,'导出数据',136,False)
    for i,(label,value,change) in enumerate([('有效播放次数','528,461','+18.6%'),('观看用户数','84,203','+12.3%'),('平均观看时长','12 分 36 秒','+8.2%'),('分集完播率','72.4%','+3.1%')]):
        x=264+i*288;b.card(x,202,272,136);b.tx(x+24,234,label,13,A['secondary']);b.tx(x+24,280,value,28,weight=700);b.tx(x+24,316,'较上一个 7 天 '+change,12,A['success'])
    b.card(264,362,1136,306,'播放趋势')
    b.tx(1376,399,'10-20 — 10-26 · 每日有效播放',12,A['secondary'],anchor='end')
    for i,label in enumerate(['10 万','7.5 万','5 万','2.5 万']):
        y=438+i*50;b.tx(288,y+4,label,11,A['secondary']);b.line(348,y,1360,y,A['border'])
    b.parts.append(f'<path d="M360 578 C440 570 452 534 520 544 S640 566 688 504 S824 522 856 480 S1008 500 1024 454 S1160 474 1192 438 S1320 444 1350 422 L1350 610 L360 610 Z" fill="{A["brandSoft"]}"/>')
    b.parts.append(f'<path d="M360 578 C440 570 452 534 520 544 S640 566 688 504 S824 522 856 480 S1008 500 1024 454 S1160 474 1192 438 S1320 444 1350 422" fill="none" stroke="{A["brand"]}" stroke-width="3"/>')
    for i in range(7):b.tx(360+i*165,640,'10-'+str(20+i),11,A['secondary'],anchor='middle')
    b.card(264,692,1136,262,'热门剧目')
    table_head(b,746,['排名 / 剧目','播放次数','观看人数','分集完播率'],[308,764,984,1220])
    for i,data in enumerate(DRAMAS[:3]):
        y=812+i*48;b.tx(308,y,str(i+1).zfill(2),14,A['brand'],700);b.tx(364,y,data[1],14,weight=500);b.tx(764,y,['128,402','104,612','86,932'][i],13);b.tx(984,y,['24,096','20,812','16,758'][i],13);b.tx(1220,y,['78.2%','75.4%','73.6%'][i],13)
    b.save('分析页：时间范围、趋势和内容排行。示意数据不代表已实现埋点或统计接口。')


def login():
    b=Board('admin-login','后台登录')
    b.rect(0,0,752,1000,M['bg'],0);b.photo('sea',0,0,752,1000,0);b.gradient(0,0,752,1000,.96)
    b.rect(56,52,44,44,M['brand'],14);b.icon('play',68,64,20,M['bg']);b.tx(116,82,'映刻',28,'#FFFFFF',700)
    b.tx(56,662,'让好故事，',48,'#FFFFFF',700);b.tx(56,734,'被更多人看见。',48,'#FFFFFF',700);b.tx(58,792,'从每一次用心上传，到每一刻精彩相遇。',17,'#D7DCE5');b.tx(58,934,'YINGKE  /  CONTENT OPERATIONS',12,'#A5ACBB')
    b.tx(880,284,'欢迎回来',32,weight=700);b.tx(880,324,'登录映刻运营管理平台',15,A['secondary']);b.field(880,390,'账号','请输入登录账号',432);b.field(880,496,'密码','请输入密码',432);b.icon('eye',1276,525,18)
    b.btn(880,608,'登录',432,target='admin-overview',h=48);b.tx(1096,699,'账号由系统管理员分配，暂不开放自助注册。',12,A['secondary'],anchor='middle');b.icon('shield-check',988,774,16,A['secondary']);b.tx(1012,788,'仅供授权运营人员使用',12,A['secondary']);b.tx(1096,934,'映刻 · 运营管理平台',12,A['secondary'],anchor='middle')
    b.save('后台登录设计。按钮仅进入演示工作台，不验证或存储凭证。')


def status(b):
    b.tx(24,28,'9:41',13,weight=600);b.icon('volume-2',306,14,16);b.rect(334,16,25,11,'none',3,M['text']);b.rect(337,19,18,5,M['text'],1);b.rect(360,19,2,5,M['text'],1)


def bottom(b,active='发现'):
    b.rect(0,758,393,94,M['bg'],0);b.line(0,758,393,758)
    for i,(ico,label,target) in enumerate([('house','发现','app-discover'),('clapperboard','剧场','app-theater'),('bookmark','追剧','app-library'),('user-round','我的','app-profile')]):
        x=49+i*98;color=M['brand'] if active==label else M['secondary'];b.icon(ico,x-12,774,24,color);b.tx(x,818,label,11,color,600 if active==label else 400,'middle');b.link(i*98,760,98,70,target,label)
    b.rect(132,837,129,5,M['text'],3)


def mobile(key,title):
    b=Board(key,title,True);status(b);return b


def discover():
    b=mobile('app-discover','发现 · 首页')
    b.tx(20,78,'映刻',28,weight=700);b.tx(84,76,'好故事，随时入戏。',11,M['secondary']);b.icon('search',345,56,24);b.link(330,44,48,48,'app-search','搜索短剧')
    for i,label in enumerate(['推荐','新剧','都市','甜宠','悬疑']):b.tx(20+i*76,120,label,15,M['text'] if i==0 else M['secondary'],600 if i==0 else 400)
    b.rect(20,131,28,3,M['brand'],2);b.photo('night',20,152,353,320,20);b.gradient(20,152,353,320,.96,20)
    b.rect(36,168,68,24,M['brand'],6);b.tx(70,185,'本周精选',11,M['onBrand'],600,'middle');b.tx(40,366,'长夜微光',32,weight=700);b.tx(40,397,'当秘密苏醒，谁会成为那束光？',13,'#E5E7EB');b.tx(40,425,'都市悬疑 · 全 36 集',12,M['secondary']);b.btn(253,412,'立即观看',100,True,'app-player',40);b.link(20,152,353,240,'app-detail','查看长夜微光详情')
    b.tx(20,517,'为你精选',20,weight=700);b.tx(373,515,'更多 ›',12,M['secondary'],anchor='end');b.link(310,488,63,40,'app-theater','查看更多剧目')
    for i,data in enumerate([DRAMAS[1],DRAMAS[2],DRAMAS[3]]):b.poster(data,20+i*121,538,111,148)
    bottom(b);b.save('App 发现页：分类、编辑精选、剧目海报和底部导航。')


def detail():
    b=Board('app-detail','剧目详情',True);b.photo('night',0,0,393,398,0);b.gradient(0,0,393,398,1);status(b);b.icon('chevron-left',20,58,24,M['text']);b.link(8,42,48,48,'app-discover','返回发现');b.icon('share-2',345,58,22,M['text'])
    b.tx(20,340,'长夜微光',30,weight=700);b.tx(20,374,'都市 · 悬疑   /   全 36 集   /   已完结',13,M['secondary']);b.rect(20,402,78,28,M['raised'],6);b.tx(59,421,'编辑精选',11,M['brand'],500,'middle');b.tx(20,464,'每一束光，都藏着一个秘密。',17,weight=600)
    b.tx(20,498,'多年后重返故城的她，在一封未寄出的信中，\n发现一段被所有人遗忘的往事。当真相一点点\n浮现，守护与背叛也终于有了答案。',13,M['secondary'])
    b.tx(20,592,'选集',19,weight=700);b.tx(373,592,'全 36 集  ›',12,M['secondary'],anchor='end')
    for i in range(5):b.btn(20+i*72,616,str(i+1).zfill(2),65,i==0,'app-player' if i==0 else 'app-episodes',48)
    b.tx(20,706,'连播开启 · 播完自动进入下一集',12,M['secondary']);b.rect(0,744,393,108,M['bg'],0);b.btn(20,760,'＋ 追剧',104,False,'app-library',48);b.btn(136,760,'开始观看 · 第 1 集',237,True,'app-player',48);b.rect(132,837,129,5,M['text'],3)
    b.link(20,566,353,44,'app-episodes','打开全部选集');b.save('剧目详情：简介、完结状态、选集、追剧和开始播放入口。')


def player(key='app-player',sheet=False,error=False):
    b=Board(key,'播放异常' if error else '播放 · 选集' if sheet else '沉浸播放',True)
    b.photo('night',0,0,393,852,0);b.gradient(0,0,393,852,.98);b.rect(0,0,393,104,M['bg'],0,opacity=.35);status(b)
    b.icon('chevron-left',16,56,24,M['text']);b.link(4,42,48,48,'app-detail','退出播放');b.tx(52,74,'长夜微光',16,weight=600);b.tx(52,98,'第 1 集 / 全 36 集',12,'#E4E7EC');b.icon('ellipsis',345,58,24,M['text'])
    b.tx(196,562,'“这一次，我不会再错过你。”',17,'#FFFFFF',500,'middle')
    for y,ico,label,target in [(478,'heart','喜欢',None),(554,'bookmark','追剧','app-library'),(630,'list-video','选集','app-episodes')]:
        b.rect(331,y-10,48,48,M['bg'],24,opacity=.65);b.icon(ico,343,y+2,24,M['text']);b.tx(355,y+58,label,11,M['text'],400,'middle')
        if target:b.link(331,y-10,48,72,target,label)
    b.tx(20,704,'长夜微光 · 第 1 集',18,weight=700);b.tx(20,732,'向上滑动，进入下一集',12,'#D8DCE4');b.line(20,766,373,766,'#8A909E',2);b.line(20,766,154,766,M['brand'],3);b.rect(150,762,8,8,M['brand'],4);b.icon('pause',20,786,24,M['text']);b.tx(56,805,'00:48 / 02:18',12);b.tx(373,805,'清晰度 · 自动',12,anchor='end');b.rect(132,837,129,5,M['text'],3)
    b.link(44,140,268,340,'app-playback-error','演示播放中断状态')
    if sheet:
        b.rect(0,0,393,852,M['bg'],0,opacity=.4);b.rect(0,348,393,504,M['surface'],24);b.rect(172,360,49,4,M['border'],2);b.tx(20,408,'长夜微光',20,weight=700);b.icon('x',345,386,24);b.link(330,374,48,48,'app-player','关闭选集');b.tx(20,440,'全 36 集 · 已完结',12,M['secondary']);b.tx(373,440,'正序',12,M['secondary'],anchor='end')
        for i in range(30):
            x=20+(i%5)*72;y=464+(i//5)*48;b.rect(x,y,65,40,M['brand'] if i==0 else M['raised'],8);b.tx(x+32.5,y+25,str(i+1).zfill(2),13,M['onBrand'] if i==0 else M['text'],600 if i==0 else 400,'middle');b.link(x,y,65,40,'app-player','播放第'+str(i+1)+'集')
        b.tx(20,784,'上滑继续查看 31—36 集',12,M['secondary']);b.link(20,764,353,44,'app-episodes-more','查看最后六集');b.rect(132,837,129,5,M['text'],3)
    if error:
        b.rect(0,120,393,600,M['bg'],0,opacity=.86);b.icon('refresh-cw',176,290,40,M['secondary']);b.tx(196,374,'播放暂时中断',23,weight=700,anchor='middle');b.tx(196,410,'检查网络后重试，将从刚才的位置继续。',12,M['secondary'],anchor='middle');b.btn(96,446,'重新播放',201,True,'app-player',48);b.btn(96,510,'返回剧目',201,False,'app-detail',48)
    b.save('选集浮层：当前集高亮、剧集编号和关闭入口。' if sheet else '播放失败状态：重试恢复位置与返回剧目。' if error else '竖屏播放设计：追剧、选集、进度和自动清晰度；原型不包含真实视频。')


def episodes_more():
    b=mobile('app-episodes-more','全部选集 · 最后六集');b.icon('chevron-left',20,60,24);b.link(8,46,48,48,'app-episodes','返回选集');b.tx(64,80,'长夜微光 · 选集',20,weight=700);b.tx(20,146,'第 31—36 集',15,weight=600);b.tx(20,177,'全 36 集 · 已完结',12,M['secondary'])
    for i in range(6):
        x=20+(i%5)*72;y=210+(i//5)*60;b.btn(x,y,str(i+31),65,False,'app-player',48)
    b.tx(20,380,'选择一集，继续你的故事。',14,M['secondary']);b.save('选集列表的尾部状态，确保最后六集可访问。')


def theater():
    b=mobile('app-theater','剧场 · 分类浏览');b.tx(20,82,'剧场',28,weight=700);b.icon('search',345,58,24);b.link(330,46,48,48,'app-search','搜索剧目');b.tx(20,120,'按心情，选一个故事。',13,M['secondary'])
    for i,label in enumerate(['全部','都市','甜宠','悬疑','治愈']):
        x=20+i*72;b.rect(x,146,64,36,M['brand'] if i==0 else M['raised'],999);b.tx(x+32,170,label,13,M['onBrand'] if i==0 else M['secondary'],500,'middle')
    b.tx(20,218,'热门推荐',18,weight=700);b.tx(373,218,'最近上新⌄',12,M['secondary'],anchor='end')
    for i,data in enumerate(DRAMAS):b.poster(data,20+(i%3)*121,242+(i//3)*238,111,174)
    bottom(b,'剧场');b.save('剧场：题材筛选、排序与多列海报浏览。筛选为视觉状态。')


def search():
    b=mobile('app-search','搜索短剧');b.icon('chevron-left',16,60,24);b.link(4,46,48,48,'app-discover','返回发现');b.rect(52,50,276,44,M['raised'],12);b.icon('search',64,62,20);b.tx(94,78,'长夜',14);b.icon('x',298,64,16);b.tx(373,78,'搜索',14,M['brand'],500,'end')
    b.tx(20,142,'找到 1 部相关短剧',13,M['secondary']);b.photo('night',20,166,112,168,12);b.tx(148,194,'长夜微光',20,weight=700);b.tx(148,226,'都市 · 悬疑',12,M['secondary']);b.tx(148,254,'全 36 集 · 已完结',12,M['secondary']);b.btn(148,284,'开始观看',140,True,'app-player',44);b.link(20,166,112,168,'app-detail','打开详情')
    b.line(20,364,373,364);b.tx(20,410,'大家都在看',18,weight=700)
    for i,data in enumerate(DRAMAS[1:4]):b.poster(data,20+i*121,434,111,174)
    b.tx(20,716,'试试搜索剧名或题材，发现下一个好故事。',12,M['secondary']);b.save('搜索结果：剧名匹配、直接播放和推荐内容；搜索输入为示意。')


def library_app():
    b=mobile('app-library','追剧 · 我的片单');b.tx(20,82,'我的追剧',28,weight=700);b.icon('ellipsis',345,58,24);b.tx(20,130,'追剧  6',15,M['text'],600);b.tx(136,130,'观看记录',15,M['secondary']);b.link(120,104,120,44,'app-history','观看记录');b.rect(20,142,32,3,M['brand'],2)
    b.rect(20,166,353,120,M['surface'],16);b.photo('night',32,178,66,96,8);b.tx(114,202,'上次看到这里',11,M['brand'],500);b.tx(114,230,'长夜微光 · 第 12 集',15,weight=600);b.tx(114,258,'还剩 00:42',12,M['secondary']);b.rect(313,202,40,40,M['brand'],20);b.icon('play',324,213,18,M['bg']);b.link(20,166,353,120,'app-player','继续上次播放')
    b.tx(20,330,'已追剧',18,weight=700);b.tx(373,330,'管理',12,M['secondary'],anchor='end')
    for i,data in enumerate(DRAMAS[:6]):b.poster(data,20+(i%3)*121,350+(i//3)*204,111,142)
    bottom(b,'追剧');b.save('追剧：继续观看和收藏片单，观看记录独立可达。')


def history():
    b=mobile('app-history','观看记录');b.icon('chevron-left',16,60,24);b.link(4,46,48,48,'app-library','返回追剧');b.tx(64,80,'观看记录',22,weight=700);b.tx(373,80,'管理',13,M['secondary'],anchor='end');b.tx(20,142,'今天',15,weight=600)
    for i,data in enumerate(DRAMAS[:3]):
        y=166+i*158;b.photo(data[0],20,y,88,128,10);b.tx(124,y+26,data[1],18,weight=600);b.tx(124,y+56,'看到第 '+str([12,8,3][i])+' 集 · 01:36',12,M['secondary']);b.rect(124,y+76,230,3,M['border'],2);b.rect(124,y+76,[148,94,182][i],3,M['brand'],2);b.btn(124,y+96,'继续观看',136,False,'app-player',36)
    b.save('观看记录：集号、进度、继续观看；原型使用固定示例进度。')


def profile():
    b=mobile('app-profile','我的 · 个人中心');b.tx(20,82,'我的',28,weight=700);b.icon('settings',345,58,24);b.rect(20,120,353,152,M['surface'],20);b.rect(40,142,64,64,M['brand'],32);b.tx(72,184,'映',25,M['onBrand'],700,'middle');b.tx(120,166,'故事收藏家',20,weight=700);b.tx(120,196,'今天，也有好故事等你。',12,M['secondary']);b.tx(40,246,'追剧 6 部',13);b.tx(202,246,'观看 24 集',13,M['secondary'])
    b.rect(20,296,353,88,M['raised'],16);b.icon('history',40,322,24,M['brand']);b.tx(84,328,'继续上次观看',15,weight=600);b.tx(84,354,'长夜微光 · 第 12 集',12,M['secondary']);b.icon('chevron-right',337,330,20);b.link(20,296,353,88,'app-player','继续观看')
    for i,(ico,label,meta,target) in enumerate([('bookmark','我的追剧','6 部','app-library'),('history','观看记录','最近看过','app-history'),('volume-2','播放设置','自动连播',None),('circle-alert','帮助与反馈','',None),('shield-check','隐私与条款','',None)]):
        y=420+i*62;b.icon(ico,24,y,22);b.tx(64,y+17,label,14);b.tx(333,y+17,meta,12,M['secondary'],anchor='end');b.icon('chevron-right',349,y+2,16)
        if target:b.link(20,y-12,353,48,target,label)
    bottom(b,'我的');b.save('个人中心：追剧、历史、播放设置和帮助入口；登录和隐私协议内容后续单独设计。')


def import_sheets():
    """One SVG per Figma page; retain screen names, vectors and embedded images."""
    folder = ROOT / 'figma-import'
    folder.mkdir(exist_ok=True)
    for group, columns, gap in [('Admin', 3, 80), ('App', 6, 64)]:
        screens = [s for s in SCREENS if s['group'] == group]
        width, height = (1440, 1000) if group == 'Admin' else (393, 852)
        total_w = columns * (width + gap) + gap
        total_h = ((len(screens) + columns - 1) // columns) * (height + 100) + 180
        pieces = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{total_w}" height="{total_h}" viewBox="0 0 {total_w} {total_h}">', f'<rect width="{total_w}" height="{total_h}" fill="#E8EAEE"/>', f'<text x="{gap}" y="68" font-family="Noto Sans SC, PingFang SC, sans-serif" font-size="32" font-weight="700" fill="#101828">映刻 / {"运营管理平台" if group == "Admin" else "短剧 App"} / V1</text>']
        for index, screen in enumerate(screens):
            x = gap + (index % columns) * (width + gap)
            y = 160 + (index // columns) * (height + 100)
            raw = (ROOT / 'screens' / f'{screen["id"]}.svg').read_text()
            raw = re.sub(r'<svg[^>]*>', '', raw, count=1).removesuffix('</svg>')
            for name in re.findall(r'id="([^"]+)"', raw):
                raw = raw.replace(f'id="{name}"', f'id="{index}_{name}"').replace(f'#{name})', f'#{index}_{name})')
            raw = re.sub(r'<a [^>]*>(.*?)</a>', '', raw)
            pieces.append(f'<text x="{x}" y="{y-20}" font-family="Noto Sans SC, PingFang SC, sans-serif" font-size="18" fill="#344054">{index+1:02d} / {esc(screen["title"])}</text>')
            pieces.append(f'<g id="{screen["id"]}" transform="translate({x} {y})">{raw}</g>')
        pieces.append('</svg>')
        (folder / f'yingke-{group.lower()}.svg').write_text(''.join(pieces))


if __name__ == '__main__':
    (ROOT/'screens').mkdir(exist_ok=True)
    for fn in [overview,library,upload,review,operations,assets,accounts,analytics,login,discover,detail,player,episodes_more,theater,search,library_app,history,profile]:fn()
    player('app-episodes',sheet=True)
    player('app-playback-error',error=True)
    import_sheets()
    (ROOT/'screens.json').write_text(json.dumps(SCREENS,ensure_ascii=False,indent=2)+'\n')
    print(f'Generated {len(SCREENS)} editable design screens.')
