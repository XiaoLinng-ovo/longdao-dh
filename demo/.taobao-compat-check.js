
(function () {
    const rawTaobaoCategoryTree = [{"first":["超级立减","抢省钱补贴"],"items":[{"name":"领省钱补贴","first":"领省钱补贴","leaves":["抢官方补贴","防酷暑清凉好物","夏季清凉冰饮","平板电脑省钱榜","天天领金币 100金币抵1元","企业采购会员专享折上折","天猫U先试大牌小样","实力好货采购优选","9.9元精选超值好物","日用百货送上门","全网低价1折起"]},{"name":"热销推荐","first":"热销榜单","leaves":["折叠椅热销榜","保暖冲锋裤热销榜","礼盒装肉类零食热销榜","低脂麦片热销榜","全麦啤酒热销榜","甜味腊肠热销榜","花茶热销榜","猴魁热销榜","干燕窝热销榜","蛋白质粉热销榜","便携恒温调奶器热销榜","塑身衣热销榜","勃肯鞋热销榜","自拍杆热销榜","控油粉底液热销榜","超生除螨除粉尘","美毛狗主粮热销榜","鸡肉猫条热销榜"]},{"name":"性价比之选","first":"热销榜单","leaves":["黄金手链好价榜","浪漫香水礼物好价榜","精致彩妆套装好价榜","香薰精油","养生膏好价榜","药膳养生汤料好价榜","热水瓶好价榜","蚕丝被好价榜","牛肉丸好价榜","针织帽好评榜","可登机行李箱好评榜","牛腱子好评榜","鸡熟食好评榜"]},{"name":"好评推荐","first":"热销榜单","leaves":["大功率吹风机好评榜","千元黄金项链","樱桃鹅肝高端食材局","坚果礼盒早准备","电视机热销榜","蜂王浆好评榜","即食花胶好评榜","低脂纯牛奶好评榜","女士保暖背心好评榜","电动车雨披好评榜"]},{"name":"居家幸福感","first":"热销榜单","leaves":["抽纸热销榜","皮艺床热销榜","飘窗垫热销榜","床单带绒软乎乎","懒人沙发好价榜","电动牙刷好价榜","香薰蜡烛热销榜","围炉养生壶好价","空气炸锅热销榜","榨汁机热销榜","破壁机热销榜","电磁炉好价榜","厨房置物架热销榜"]},{"name":"大家都在搜","first":"热搜速递","leaves":["新奇玩具大赏","狂晒不黑高段位防晒","空调清洗全套工具","健身包都智能化了","够麻够辣的钵钵鸡拌面"]}]},{"first":["电脑","配件","办公","文具"],"items":[{"name":"热卖频道","first":"电脑","leaves":["潮电数码频道"]},{"name":"电脑整机","first":"电脑","leaves":["笔记本电脑","游戏本","平板电脑","DIY电脑","服务器/工作站","一体机","闺蜜机"]},{"name":"电脑配件","first":"配件","leaves":["显示器","CPU","主板","显卡","硬盘","内存","机箱","电源","散热器","显示器支架","光驱","声卡","装机配件","SSD固态硬盘","组装电脑","USB分线器","主板CPU"]},{"name":"外设产品","first":"配件","leaves":["鼠标","键盘","网络仪表仪器","U盘","移动硬盘","摄像头","手写板","UPS电源","平板电脑配件","笔记本配件","投屏器","扩展坞"]},{"name":"游戏设备","first":"配件","leaves":["游戏机","游戏耳机","手柄/方向盘","游戏软件","游戏周边","游戏手办"]},{"name":"网络产品","first":"配件","leaves":["路由器","网络机顶盒","交换机","网络存储","网卡","5G/4G上网","网线","网络配件"]},{"name":"办公设备","first":"办公","leaves":["投影机","打印机","传真设备","碎纸机","考勤门禁","收银机","保险柜","安防监控"]},{"name":"办公耗材","first":"办公","leaves":["墨粉","墨盒","色带","纸类","刻录光盘","电脑打印纸","条码标签纸","收银纸","卡纸"]},{"name":"财务办公","first":"办公","leaves":["订书机","票夹","大头针","美工刀","胶带","复写纸","号码机","印泥","账本","计算器"]},{"name":"书写工具","first":"文具","leaves":["钢笔","记号笔","荧光笔","油漆笔","秀丽笔","圆珠笔","中性笔","笔芯","铅笔"]},{"name":"本册纸签","first":"文具","leaves":["记事本","日记本","作业本","教学用本","手帐","纪念册","索引纸","文稿纸","相册","明信片"]},{"name":"学习用品","first":"文具","leaves":["卷笔刀","练字帖","拼音机口算机","橡皮擦","修正带","阅读架","文具盒","地球仪"]},{"name":"绘画书法","first":"文具","leaves":["画纸","颜料画笔","勾线笔","蜡笔","水彩笔","画架","文房套装","砚台","毛笔字帖","宣纸"]}]},{"first":["工业品","商业","农业","定制"],"items":[{"name":"五金机电","first":"工业品","leaves":["发电机","阀门","热风枪","气钉枪","油水分离器","污水提升器","压力罐","攻丝机","鼓风机","气动扳手","电焊机","电焊钳","切割机","金属探测仪"]},{"name":"电子元件","first":"工业品","leaves":["网线","磁铁","电路板","开发板","树莓派","电容器","传感器","继电器","电源模块","开关按钮","电机马达","信号放大器","二极管","连接器","芯片"]},{"name":"磨具磨料","first":"工业品","leaves":["切割片","百页轮","抛光轮","工业百洁布","钢丝轮","砂纸","纱布","磨头"]},{"name":"机械设备","first":"工业品","leaves":["挖掘机","叉车","粉碎机","压缩机","搅拌机","注塑机","输送机","上料机","剥线机","颗粒机","洒水车","观光车","车床","压路机","烘干机"]},{"name":"零件耗材","first":"工业品","leaves":["螺丝","螺母","铆钉","钻头","铣刀","丝锥","密封圈","轴承","链条","气缸","软管","气管","弹簧","滑轮","管卡"]},{"name":"工控安防","first":"工业品","leaves":["变压器","变频器","断路器","逆变器","蓄电池","发电板","计数器","定时器","隔离网","防护栏","灭火器","反光背心","安全帽","警戒带","减速带"]},{"name":"实验化学","first":"工业品","leaves":["工业润滑油","润滑脂","切削液","防锈剂","化学试剂","实验室试剂","实验室器材","实验室设备"]},{"name":"金属橡塑","first":"工业品","leaves":["铝型材","不锈钢板","钢管","钢筋","铁板","铝板","铝管","彩钢瓦","POM板","塑料板","尼龙板","橡胶垫","橡胶气囊","橡胶管","石墨"]},{"name":"纺织面料","first":"工业品","leaves":["梭织面料","纺织机械","面料/布类","土工布","牛仔","纱线","面料样衣","纺织原料"]},{"name":"包装印刷","first":"商业","leaves":["塑料袋","纸箱","自封袋","气泡膜","快递袋","包装胶带","编织袋","缠绕膜","泡沫箱"]},{"name":"商业家具","first":"商业","leaves":["货架","展柜","广告牌","易拉宝","收银台","灯箱","服装展示架","更衣柜","酒店桌椅","平板手推车","超市货架","摆摊车","火锅桌","冷藏展示柜","洗头床","理发椅","理发镜台","寄存柜","五金货架"]},{"name":"商业设备","first":"商业","leaves":["商用洗碗机","商用炉灶","商用油烟机","家禽脱毛机","商用冷藏柜","商用扫地机","商用洗车机","商用冷水机"]},{"name":"市政景观","first":"商业","leaves":["雕塑","花箱","岗亭","消防柜","防爆柜","排椅","标志标识","移动厕所","旗杆","讲台"]},{"name":"商务服务","first":"商业","leaves":["工商注册","代理记账","短视频动画","平面设计","3D绘图","logo设计","知识产权","PPT制作","标书制作"]},{"name":"农用物资","first":"农业","leaves":["农药","肥料","种子种苗","性诱剂/信息素","农技农服"]},{"name":"畜牧养殖","first":"农业","leaves":["饲料","兽药","养殖设备","蚊香棒/蝇香","保温灯","动物种苗"]},{"name":"农机百货","first":"农业","leaves":["微耕机","农膜篷布","温室大棚","刀/剪/锯","喷雾器/打药机","喷灌/滴灌","农产品加工","农业机械"]},{"name":"商务定制","first":"定制","leaves":["包装定制","奖杯奖牌","不干胶定制","印章定制","工牌定制","工装定制","证书奖状"]},{"name":"个人定制","first":"定制","leaves":["照片冲印","海报印刷","饰品定制","贺卡/卡贴","手机壳定制","西服定制"]}]},{"first":["家电","手机","通信","数码"],"items":[{"name":"热卖频道","first":"热卖频道","leaves":["潮电数码频道","家具家电频道"]},{"name":"电视","first":"家电","leaves":["4k超高清","智能电视","会议电视","全面屏电视","电视音响套装","100寸电视","电视挂架"]},{"name":"空调","first":"家电","leaves":["挂式空调","柜式空调","中央空调","新风空调","移动空调","挂机1.5匹","柜机3匹"]},{"name":"洗衣机","first":"家电","leaves":["滚筒洗衣机","洗烘一体机","波轮洗衣机","洗烘套装","迷你洗衣机","洗衣机配件","烘干机"]},{"name":"冰箱","first":"家电","leaves":["多门","对开门","十字对开门","双门","冰洗套装","冷柜/冰吧","酒柜","冰箱配件","风冷无霜"]},{"name":"厨电","first":"家电","leaves":["油烟机","灶具","集成灶","集成水槽","消毒柜","洗碗机","电热水器","壁挂炉","燃气热水器","空气能热水器","太阳能热水器","破壁机","咖啡机","榨汁机","烤箱","厨师机","电热水壶","面包机","空气炸锅","养生壶","电磁炉","电饭煲","电压力锅","微波炉"]},{"name":"手机","first":"手机","leaves":["新品手机","手机维修","AI手机","5G手机","游戏手机","学习手机","对讲机"]},{"name":"运营商","first":"通信","leaves":["合约机","手机卡","宽带","充话费/流量","中国电信","中国移动","中国联通"]},{"name":"手机配件","first":"数码","leaves":["手机壳","贴膜","手机存储卡","数据线","充电器","创意配件","手机饰品","手机支架"]},{"name":"环境电器","first":"数码","leaves":["取暖器","空气净化器","加湿器","净水器","饮水机","除湿机","电风扇","冷风扇"]},{"name":"个护健康","first":"数码","leaves":["剃须刀","电动牙刷","冲牙器","电吹风","卷/直发器","理发器","美容仪"]},{"name":"清洁电器","first":"数码","leaves":["吸尘器","扫地机器人","擦窗机器人","蒸汽/电动拖把","除螨仪","洗地机"]},{"name":"视听影音","first":"数码","leaves":["家庭影院","KTV音响","迷你音响","DVD功放","回音壁","麦克风"]},{"name":"摄影摄像","first":"数码","leaves":["数码相机","微单相机","单反相机","拍立得","运动相机","胶卷相机","摄像机","镜头"]},{"name":"影音娱乐","first":"数码","leaves":["无线耳机","音箱","收音机","音频线","有线耳机","直播设备","头戴式耳机"]},{"name":"智能设备","first":"数码","leaves":["智能手表","智能手环","监控摄像","XR设备","智能家居","健康监测","无人机"]},{"name":"电子教育","first":"数码","leaves":["学习机","点读机/笔","早教益智","录音笔","电纸书","电子词典","复读机","翻译机"]},{"name":"家电配件","first":"数码","leaves":["电视配件","空调配件","洗衣机配件","冰箱配件","厨卫大电配件","厨房小电配件"]},{"name":"家电服务","first":"数码","leaves":["空调清洗","家电维修","家电清洗"]}]},{"first":["家具","家装","家居","厨具"],"items":[{"name":"热卖频道","first":"热卖频道","leaves":["家装频道","家居家享频道"]},{"name":"全屋家具","first":"家具","leaves":["极有家","床","床垫","沙发","茶几","电视柜","休闲椅","书架","鞋柜","餐桌","餐椅","餐边柜","酒柜","厨房岛台","床头柜","五斗柜","衣柜","梳妆台","穿衣镜"]},{"name":"儿童家具","first":"家具","leaves":["儿童床","儿童桌椅","儿童衣柜","学习桌","玩具收纳","儿童书架","儿童餐椅","尿布台"]},{"name":"办公家具","first":"家具","leaves":["办公桌","办公椅","办公沙发","办公柜类","人体工学椅","办公升降桌","静音仓","大班台","会议桌","会议椅","培训桌","屏风隔断","接待台","演讲台","大板桌","报刊架","密集柜","零件柜"]},{"name":"全屋定制","first":"家装","leaves":["定制衣柜","榻榻米","橱柜","门","地暖","室内门","防盗门窗","淋浴房","壁挂炉","散热器"]},{"name":"建筑材料","first":"家装","leaves":["油漆涂料","涂刷辅料","瓷砖","地板","壁纸","强化地板","美缝剂","防水涂料","木材/板材"]},{"name":"厨房卫浴","first":"家装","leaves":["水槽","龙头","淋浴花洒","马桶","智能马桶","智能马桶盖","厨卫挂件","浴室柜","浴霸"]},{"name":"五金电工","first":"家装","leaves":["指纹锁","电动工具","手动工具","测量工具","工具箱","开关插座","配电箱","机械锁","拉手"]},{"name":"装修设计","first":"家装","leaves":["全包装修","半包装修","家装设计","局部装修","安装服务","装修公司","旧房翻新"]},{"name":"全屋灯具","first":"家居","leaves":["吸顶灯","吊灯","台灯","筒灯","庭院灯","装饰灯","LED灯","氛围照明","落地灯","手电"]},{"name":"床上用品","first":"家居","leaves":["床品四件套","婚庆用品","被子","枕头","毛毯","电热毯","凉席","蚊帐","婴童床品套件","婴童枕头","婴童被子","婴童蚊帐","婴童凉席","婴童床垫"]},{"name":"居家布艺","first":"家居","leaves":["窗帘窗纱","门帘","桌布","抱枕靠垫","沙发垫","飘窗垫","地毯","地垫","蒲团"]},{"name":"生活日用","first":"家居","leaves":["衣架","化妆镜","洗漱杯","香薰","火机烟具","马桶刷","净化除味","雨伞雨具"]},{"name":"收纳用品","first":"家居","leaves":["真空收纳袋","化妆品收纳","内衣收纳盒","手办收纳","洞洞板","鞋子收纳","收纳柜"]},{"name":"家居饰品","first":"家居","leaves":["现代装饰画","油画","桌面摆件","落地摆件","电表箱装饰画","钟饰壁饰","节庆用品"]},{"name":"厨房厨具","first":"厨具","leaves":["酒具","锅具","炒锅","碗碟","刀剪菜板","茶具","咖啡具","置物架"]},{"name":"厨房储物","first":"厨具","leaves":["调味品罐","油壶","密封罐","米桶","料理盒","泡酒瓶"]},{"name":"烧烤用具","first":"厨具","leaves":["烧烤架","烧烤炉","烧烤刷","烧烤网","烧烤夹","烧烤盘","锡纸","烧烤炭"]},{"name":"餐饮用具","first":"厨具","leaves":["餐具","水杯","水壶","酒具","保鲜容器","一次性餐桌用品"]}]},{"first":["女装","男装","内衣","配饰"],"items":[{"name":"热卖频道","first":"热卖频道","leaves":["时尚服饰频道","潮流穿搭风向标"]},{"name":"流行女装","first":"女装","leaves":["当季热卖","新品推荐","商场同款","连衣裙","T恤","衬衫","外套","针织衫","风衣","西服","卫衣","马夹","大衣","皮衣/皮草","毛衣","羽绒服","休闲裤","牛仔裤","短裤","直筒裤","工装裤","西裤","运动裤","半身裙"]},{"name":"流行男装","first":"男装","leaves":["当季热卖","衬衫","卫衣","POLO衫","T恤","针织衫","毛衣","羊绒衫","休闲裤","牛仔裤","西裤","外套","风衣","大衣","牛仔外套","棉衣","羽绒服","西装","皮衣","马甲","棒球服"]},{"name":"女士内衣","first":"内衣","leaves":["女士内裤","无钢圈","聚拢","打底背心","文胸套装","塑身内衣","家居服","丝袜裤袜"]},{"name":"男士内衣","first":"内衣","leaves":["男士内裤","男袜","男士背心","男士家居服","平角裤","组合内裤"]},{"name":"服饰配饰","first":"配饰","leaves":["渔夫帽","棒球帽","贝雷帽","毛线帽","礼帽","遮阳帽","雷锋帽","女士腰带","男士腰带","裤链","丝巾","围巾","手套","耳罩","防晒袖"]},{"name":"眼镜专区","first":"配饰","leaves":["太阳眼镜","眼镜框","防蓝光","偏光","蛤蟆镜"]},{"name":"饰品专区","first":"配饰","leaves":["项链","手饰脚饰","耳饰","戒指","发饰","胸针","打火机","领带","袖扣"]},{"name":"钟表专区","first":"配饰","leaves":["DW","天梭","浪琴","欧米茄","萧邦","卡西欧","西铁城","天王","阿玛尼","国表","日韩表","儿童手表","闹钟","挂钟","座钟","钟表配件","钟表维修"]}]},{"first":["女鞋","男鞋","运动","户外"],"items":[{"name":"热卖频道","first":"热卖频道","leaves":["运动户外好物","服饰时尚频道"]},{"name":"女休闲鞋","first":"女鞋","leaves":["新品推荐","老爹鞋","内增高鞋","帆布鞋","小白鞋","板鞋","网面鞋","椰子鞋","高帮鞋"]},{"name":"女单鞋","first":"女鞋","leaves":["深口单鞋","尖头鞋","浅口单鞋","乐福鞋","女高跟鞋","玛丽珍鞋","平底鞋","粗跟鞋"]},{"name":"时尚女靴","first":"女鞋","leaves":["马丁靴","切尔西/烟筒靴","雪地靴","高筒靴","袜靴/弹力靴","过膝靴","休闲靴","短筒靴","雨靴","踝靴"]},{"name":"男休闲鞋","first":"男鞋","leaves":["新品推荐","休闲皮鞋","豆豆鞋","椰子鞋","网面鞋","高帮鞋","小白鞋","老爹鞋","帆布鞋"]},{"name":"时尚男靴","first":"男鞋","leaves":["男马丁靴","男雪地靴","男工装靴","男商务靴","男切尔西靴"]},{"name":"男商务鞋","first":"男鞋","leaves":["正装鞋","套脚商务鞋","系带商务鞋","休闲皮鞋","英伦鞋","布洛克鞋","德比鞋","冲孔鞋"]},{"name":"运动鞋包","first":"运动","leaves":["跑步鞋","休闲鞋","篮球鞋","运动包","足球鞋","专项运动鞋","训练鞋"]},{"name":"运动服饰","first":"运动","leaves":["T恤","速干衣","瑜伽裤","运动裤","运动套装","夹克/风衣","卫衣/套头衫","运动背心","健身服","运动内衣"]},{"name":"健身训练","first":"运动","leaves":["跑步机","动感单车","健身车","椭圆机","划船机","甩脂机","倒立机","踏步机","哑铃","收腹机","瑜伽用品","舞蹈用品"]},{"name":"体育用品","first":"运动","leaves":["乒乓球","羽毛球","篮球","足球","轮滑滑板","网球","高尔夫","台球","排球","田径鞋"]},{"name":"游泳用品","first":"运动","leaves":["女士泳衣","比基尼","男士泳衣","泳镜","游泳圈","游泳包防水包","泳帽","游泳配件"]},{"name":"户外服装","first":"户外","leaves":["冲锋衣","冲锋裤","速干衣","速干裤","一次性内衣裤","防晒衣","防晒裤"]},{"name":"户外装备","first":"户外","leaves":["背包","帐篷/垫子","望远镜","烧烤用具","便携桌椅床","户外配饰","军迷用品","野餐用品","睡袋/吊床","户外照明","户外工具","登山攀岩","极限户外","冲浪潜水","滑雪装备"]},{"name":"垂钓用品","first":"户外","leaves":["钓竿","鱼线","浮漂","鱼饵","钓鱼配件","渔具包","钓箱钓椅","鱼线轮","钓鱼灯","辅助装备"]}]},{"first":["汽车","珠宝","文玩","箱包"],"items":[{"name":"汽车装饰","first":"汽车","leaves":["座垫座套","脚垫","头枕腰靠","安全座椅","方向盘套","后备箱垫","车载支架","车钥匙扣","炭包/净化剂","遮阳/雪挡","车衣","贴膜","汽车窗帘","导航/中控膜","漆面保护膜","汽车脚垫"]},{"name":"汽车配件","first":"汽车","leaves":["轮胎","机油","雨刮器","车灯","火花塞","滤芯器","刹车盘","轮毂","车顶架","保险杠"]},{"name":"电动车","first":"汽车","leaves":["电动自行车","电动摩托车","平衡车","电动滑板车","电动三轮车","老年代步车","电动四轮车","电助力车","电动车头盔","电动车挡风被"]},{"name":"摩托车","first":"汽车","leaves":["摩托车","摩托车养护","摩托车护具","摩托车骑行服","摩托车头盔","摩托车骑行鞋","摩托车手套","摩托车风镜","头盔耳机"]},{"name":"车载电器","first":"汽车","leaves":["行车记录仪","智能后视镜","车载充电器","车机导航","车载蓝牙","智能驾驶","对讲电台","倒车雷达","导航仪","安全预警仪","车载净化器","车载吸尘器","洗车机","新能源充电桩"]},{"name":"汽车拍卖","first":"汽车","leaves":["新车特卖","二手车","低价起拍","法拍车","公车处置","新能源车","SUV","MPV","货卡"]},{"name":"珠宝首饰","first":"珠宝","leaves":["黄金项链/吊坠","黄金手饰","黄金戒指","K金项链","铂金首饰","钻石戒指","玉手镯","玉吊坠","彩宝首饰","珍珠项链"]},{"name":"古董文玩","first":"文玩","leaves":["钱币","邮品","书画","器具","玉石","手工艺","紫砂","古玩杂项"]},{"name":"潮流女包","first":"箱包","leaves":["单肩包","手提包","斜挎包","双肩包","钱包","手拿包","卡包/零钱包","钥匙包"]},{"name":"精品男包","first":"箱包","leaves":["男士钱包","双肩包","单肩/斜挎包","商务公文包","男士手包","卡包名片夹","钥匙包"]},{"name":"功能箱包","first":"箱包","leaves":["行李箱","拉杆包","旅行包","电脑包","休闲运动包","书包","登山包","腰包/胸包","旅行配件"]},{"name":"奢侈品","first":"箱包","leaves":["LV/路易威登","Chanel/香奈儿","PRADA","GUCCI","COACH","BALLY","YSL/圣罗兰"]}]},{"first":["食品","鲜花","酒水","健康"],"items":[{"name":"热卖频道","first":"热卖频道","leaves":["解馋美食频道"]},{"name":"淘宝买菜","first":"食品","leaves":["淘宝农场好货直发","淘宝买菜"]},{"name":"粮油调味","first":"食品","leaves":["大米","食用油","面","杂粮","调味品","南北干货","方便食品","烘焙原料","有机食品"]},{"name":"休闲食品","first":"食品","leaves":["饼干蛋糕","糖/巧克力","方便食品","肉干肉脯","营养零食","休闲零食","坚果炒货","蜜饯果干"]},{"name":"饮料冲调","first":"食品","leaves":["牛奶","酸奶","乳酸菌","茶叶","茶饮","汽水","功能饮料","饮用水","果汁","特殊/养生饮料","豆奶","椰汁","咖啡","蜂蜜/蜂产品","冲饮谷物","成人奶粉"]},{"name":"中外名酒","first":"酒类","leaves":["白酒","葡萄酒","洋酒","啤酒","黄酒/养生酒","收藏酒/陈年老酒","果酒"]},{"name":"鲜花花材","first":"鲜花","leaves":["花束","永生花","玫瑰","康乃馨","百合","洋桔梗","向日葵","小菊","鲜切枝","扶郎花","芍药","剑兰"]},{"name":"绿植盆栽","first":"鲜花","leaves":["绿萝","发财树","幸福树","虎皮兰","多肉","龟背竹","蕨类","秋海棠","兰花"]},{"name":"盆栽花卉","first":"鲜花","leaves":["蝴蝶兰","月季","绣球","长寿花","朱顶红","矮牵牛","天竺葵","长春花","非洲堇"]},{"name":"园艺用品","first":"鲜花","leaves":["花盆","花瓶","育苗盆","花架","园艺工具","花艺剪刀","花艺包装","营养土","除草机","花园装饰"]},{"name":"种子果树","first":"鲜花","leaves":["无花果","蓝莓","番茄","脆皮金桔","树莓","柠檬树","樱桃树"]},{"name":"冷饮冻食","first":"生鲜","leaves":["水饺/馄饨","汤圆/元宵","面点","奶酪/黄油","方便速食","火锅丸串","冰淇淋","低温奶","生日蛋糕"]},{"name":"新鲜水果","first":"生鲜","leaves":["苹果","橙子","奇异果/猕猴桃","火龙果","榴莲","芒果","椰子","车厘子","百香果","柚子","国产水果","进口水果"]},{"name":"蔬菜蛋品","first":"生鲜","leaves":["蛋品","叶菜类","根茎类","葱姜蒜椒","鲜菌菇","半加工豆制品","玉米","山药","地瓜/红薯"]},{"name":"精选肉类","first":"生鲜","leaves":["猪肉","牛肉","羊肉","鸡肉","鸭肉","冷鲜肉","内脏类","冷藏熟食","牛排","牛腩","鸡翅"]},{"name":"海鲜水产","first":"生鲜","leaves":["鱼类","虾类","蟹类","贝类","海参","鱿鱼/章鱼","活鲜","三文鱼","大闸蟹","小龙虾","海产干货"]},{"name":"中西药品","first":"健康","leaves":["感冒咳嗽","补肾壮阳","补气养血","止痛镇痛","耳鼻喉用药","眼科用药","口腔用药","皮肤用药","肠胃消化","风湿骨外伤","维生素/钙","心脑血管","避孕药","肝胆用药"]},{"name":"营养健康","first":"健康","leaves":["增强免疫","骨骼健康","补肾强身","肠胃养护","调节三高","缓解疲劳","养肝护肝","改善贫血","清咽利喉","美容养颜","改善睡眠","明目益智"]},{"name":"保健器械","first":"健康","leaves":["血压计","血糖仪","心电仪","体温计","胎心仪","制氧机","呼吸机","雾化器","助听器","轮椅","拐杖","养生器械","理疗仪","智能健康"]}]},{"first":["母婴","童装","玩具","宠物"],"items":[{"name":"热卖频道","first":"母婴","leaves":["天猫超市 日用百货送上门"]},{"name":"婴童洗护","first":"母婴","leaves":["婴童护肤","婴童洗浴","婴童口腔","婴童驱蚊","婴童清洁","儿童彩妆","青少年护肤","青少年洗浴"]},{"name":"婴儿奶粉","first":"母婴","leaves":["1段","2段","3段","4段","孕妈奶粉","特殊配方奶粉","有机奶粉"]},{"name":"尿裤湿巾","first":"母婴","leaves":["纸尿裤","拉拉裤","成人尿裤","婴儿湿巾","婴童柔巾","婴童乳霜纸"]},{"name":"喂养用品","first":"母婴","leaves":["奶瓶奶嘴","奶瓶盒/奶瓶存储","奶瓶干燥架","吸奶器","暖奶消毒","辅食料理机","牙胶安抚","儿童餐具","围兜","婴童直饮杯","婴童保温杯","婴童水壶"]},{"name":"宝宝辅食","first":"母婴","leaves":["米粉/米糊","菜粉/水果粉","果泥","面条","磨牙棒","宝宝米/宝宝粥","肉松/鱼松"]},{"name":"孕产妇用品","first":"母婴","leaves":["孕妇装","孕妇裤","孕妇文胸","孕妇内裤","一次性内裤","外用蜂蜜露","托腹带","孕妇枕/护腰枕","束腹带","防辐射服","孕妇背带","孕妇袜","孕妇帽","妈咪包","孕妇彩妆"]},{"name":"孕产妇营养品","first":"母婴","leaves":["叶酸","DHA","维生素","钙铁锌","牛初乳","益生菌","鱼肝油","辅酶Q10","男士叶酸"]},{"name":"哺乳用品","first":"母婴","leaves":["哺乳衣","孕妇家居服","哺乳文胸","防溢乳垫","母乳储存袋","哺乳枕"]},{"name":"乳房护理","first":"母婴","leaves":["乳头矫正","乳房精油","乳房乳霜/羊脂膏","乳晕护理","乳房护理工具"]},{"name":"童车童床","first":"童装","leaves":["安全座椅","婴儿推车","四轮推车","学步车","双胞胎推车","推车雨罩","三轮推车","单杆轻便推车","宝宝户外手推车","婴童床护栏","摇篮/摇椅","婴儿床","餐椅","尿布台/抚触台/护理台","学坐椅","防撞保护","自行车","扭扭车","滑板车","电动车"]},{"name":"童装童鞋","first":"童装","leaves":["套装","卫衣","裤子","外套","毛衣","衬衫/针织衫","户外运动服","T恤","裙子","亲子装","演出服","羽绒服","棉服","内衣裤","配饰","家居服","马甲","袜子","民族服装","婴儿礼盒","连体衣/爬服","婴童睡袋","抱被/抱毯","运动鞋","靴子","帆布鞋","皮鞋","棉鞋","凉鞋","拖鞋"]},{"name":"玩具潮玩","first":"潮玩","leaves":["益智玩具","积木拼装","毛绒玩具","娃娃玩具","动漫玩具","模型玩具","潮流盲盒","高达模型"]},{"name":"宠物食品","first":"宠物","leaves":["狗粮","猫粮","宠物零食","猫咪罐头","狗狗罐头","小宠食品","水族食品"]},{"name":"宠物玩具","first":"宠物","leaves":["狗玩具","猫玩具","鸟类玩具","小宠玩具","智能玩具","训练用具"]},{"name":"宠物日用","first":"宠物","leaves":["猫砂盆","狗厕所","猫砂","尿垫","食具水具","鱼缸/水族箱","猫狗窝"]},{"name":"宠物服饰","first":"宠物","leaves":["衣服","鞋子","颈圈/项圈","帽子/领结"]}]},{"first":["美妆","个护","娱乐","图书"],"items":[{"name":"面部护肤","first":"美妆","leaves":["狂晒不黑高段位防晒","美白","防晒","面膜","洁面","爽肤水","精华","眼霜","乳液/面霜","卸妆","润唇膏"]},{"name":"香水彩妆","first":"美妆","leaves":["隔离","粉底","腮红","口红/唇膏","眼影","散粉","美甲","女士香水","男士香水","彩妆工具","男士彩妆","彩妆套装"]},{"name":"男士护肤","first":"美妆","leaves":["控油","洁面","乳液/面霜","爽肤水","剃须","精华","防晒"]},{"name":"洗发护发","first":"个护","leaves":["洗发水","护发素","发膜/精油","造型","染发","假发","美发工具","洗护套装"]},{"name":"口腔护理","first":"个护","leaves":["牙膏","牙刷","牙线","假牙清洁"]},{"name":"身体护理","first":"个护","leaves":["沐浴露","香皂","洗手液","护手霜","走珠/止汗露","脱毛刀/膏"]},{"name":"生活用纸","first":"个护","leaves":["抽纸","手帕纸","卷筒纸","厨房用纸","悬挂式纸巾"]},{"name":"湿巾用品","first":"个护","leaves":["湿厕纸","消毒湿巾","厨房湿巾","卸妆湿巾","除胶湿巾"]},{"name":"家庭清洁","first":"个护","leaves":["空调清洗全套工具","洗洁精","洁厕剂","油污清洁剂","玻璃清洁剂","管道疏通剂","家用除霉剂","空调清洁剂","除菌喷雾","果蔬生鲜食品专用清洁剂","玩偶清洁剂"]},{"name":"清洁工具","first":"个护","leaves":["刷子","除尘掸","扫把","簸箕","拖把","垃圾桶","水桶","家务手套","围裙","水槽过滤网","油烟机过滤膜","地刮","清洁喷壶"]},{"name":"吃喝玩乐","first":"娱乐","leaves":["一辈子要去一次318线","餐饮优惠券","电影优惠券","旅游定制","酒店预订","机票预订","全球签证","景点门票","租车用车","旅游必备品","亲子研学"]},{"name":"保险服务","first":"娱乐","leaves":["家财险","医疗险","宠物险","少儿险","车险","孕产险"]},{"name":"出游租赁","first":"娱乐","leaves":["租运动相机","租微单相机","租无人机","租服装配饰","租亲子用品","租户外装备","租游戏电玩","租智能设备","企业租赁"]},{"name":"游戏充值","first":"娱乐","leaves":["steam","PSN","任天堂 eshop","Xbox store","WEGAME"]},{"name":"游戏非充","first":"娱乐","leaves":["游戏代练","Q币","游戏装备","游戏账号","游戏账号租赁"]},{"name":"各种充值","first":"娱乐","leaves":["爱奇艺","芒果TV","腾讯视频","b站","优酷","网易云音乐","QQ音乐"]},{"name":"文学小说","first":"图书","leaves":["小说","散文随笔","青春文学","传记","世界名著"]},{"name":"童书绘本","first":"图书","leaves":["0-2岁","3-6岁","7-10岁","11-14岁","科普百科","幼儿启蒙","智力开发"]},{"name":"教材教辅","first":"图书","leaves":["中小学教辅","外语学习","课外读物","英语四六级","会计类考试","国家公务员"]},{"name":"教育培训","first":"图书","leaves":["会计","考研","公考","法考","一建二建","医师药师","英语学习","日语学习","雅思/托福","文章写作","设计创作","IT编程","互联网运营","论文检测","office办公","文艺兴趣"]}]}];
    const uniq = values => [...new Set((Array.isArray(values) ? values : []).map(value => String(value || '').trim()).filter(Boolean))];
    const normalizeGroup = (group, groupIndex) => {
        const rawItems = Array.isArray(group?.items) ? group.items : [];
        const items = rawItems.map((item, itemIndex) => ({
            id: `tb-${groupIndex}-${itemIndex}`,
            name: String(item?.name || '').trim(),
            first: String(item?.first || '').trim(),
            leaves: uniq(item?.leaves),
        })).filter(item => item.name);
        const firstNames = uniq([...(Array.isArray(group?.first) ? group.first : []), ...items.map(item => item.first)]);
        return {
            id: `tb-group-${groupIndex}`,
            label: firstNames.join(' / '),
            firstLabels: firstNames,
            items,
            firstOptions: firstNames.map(first => ({
                name: first,
                items: items.filter(item => item.first === first),
            })),
        };
    };
    const taobaoCategoryGroups = (Array.isArray(rawTaobaoCategoryTree) ? rawTaobaoCategoryTree : [])
        .map(normalizeGroup)
        .filter(group => group.firstOptions.length || group.items.length);
    window.TAOBAO_CATEGORY_TREE = taobaoCategoryGroups;
    window.TAOBAO_CATEGORY_STATS = {
        groups: taobaoCategoryGroups.length,
        firstCategories: taobaoCategoryGroups.reduce((sum, group) => sum + group.firstOptions.length, 0),
        secondCategories: taobaoCategoryGroups.reduce((sum, group) => sum + group.items.length, 0),
        thirdCategories: taobaoCategoryGroups.reduce((sum, group) => sum + group.items.reduce((itemSum, item) => itemSum + item.leaves.length, 0), 0),
    };

    flow.categoryGroup = flow.categoryGroup || '';
    const previousRenderCategories = renderCategories;
    const previousSyncCatalogSelection = syncCatalogSelection;
    const previousClearSelectedLeaf = clearSelectedLeaf;
    const previousResetCategoryProductData = resetCategoryProductData;
    const previousRestoreSelectionState = restoreSelectionState;
    const previousCreateLocalProductPool = createLocalProductPool;
    const previousFilterProducts = filterProducts;
    const previousRenderProducts = renderProducts;

    const legacyCategoryAliases = {
        '美妆个护': { groupText: '美妆 / 个护', defaultIndustry: '美妆', subcategories: { '护肤': '面部护肤', '彩妆': '香水彩妆' } },
        '食品饮料': { groupText: '食品 / 鲜花 / 酒水 / 健康', defaultIndustry: '食品' },
        '服装鞋帽': { groupText: '女装 / 男装 / 内衣 / 配饰', defaultIndustry: '女装', subcategories: { '女装': '流行女装' } },
        '家居日用': { groupText: '家具 / 家装 / 家居 / 厨具', defaultIndustry: '家居', subcategories: { '家居用品': '生活日用', '厨房用品': '厨房厨具' } },
        '数码3C': { groupText: '家电 / 手机 / 通信 / 数码', defaultIndustry: '数码', subcategories: { '智能设备': '智能设备', '电脑办公': '办公设备' } },
        '母婴亲子': { groupText: '母婴 / 童装 / 玩具 / 宠物', defaultIndustry: '母婴', subcategories: { '婴幼用品': '婴童洗护', '玩具早教': '玩具潮玩' } },
        '运动户外': { groupText: '女鞋 / 男鞋 / 运动 / 户外', defaultIndustry: '运动', subcategories: { '运动装备': '健身训练', '户外休闲': '户外装备' } },
        '宠物用品': { groupText: '母婴 / 童装 / 玩具 / 宠物', defaultIndustry: '宠物', subcategories: { '宠物食品': '宠物食品', '宠物用品': '宠物日用' } },
    };
    const groupIcons = ['fa-tags', 'fa-computer', 'fa-industry', 'fa-mobile-screen-button', 'fa-house', 'fa-shirt', 'fa-person-hiking', 'fa-car-side', 'fa-utensils', 'fa-baby', 'fa-palette'];

    const getGroupByRef = ref => {
        const text = String(ref || '').trim();
        if (!text) return null;
        return taobaoCategoryGroups.find(group => group.id === text || group.label === text || group.firstLabels.join(' / ') === text) || null;
    };
    const getFirst = (group, name) => group?.firstOptions.find(item => item.name === name) || null;
    const getSecond = (first, name) => first?.items.find(item => item.name === name) || null;
    const getGroupForSelection = (industry, subcategory, leaf, preferredRef) => {
        const preferred = getGroupByRef(preferredRef);
        const candidates = taobaoCategoryGroups.filter(group => {
            const first = getFirst(group, industry);
            if (!first) return false;
            if (subcategory && !getSecond(first, subcategory)) return false;
            if (leaf && !first.items.some(item => item.name === subcategory && item.leaves.includes(leaf))) return false;
            return true;
        });
        return preferred && candidates.includes(preferred) ? preferred : (candidates[0] || (industry ? taobaoCategoryGroups.find(group => getFirst(group, industry)) : null) || null);
    };
    const aliasFor = industry => legacyCategoryAliases[String(industry || '').trim()] || null;
    const resolveSavedCategory = saved => {
        const source = saved && typeof saved === 'object' ? saved : {};
        const path = source.lastSelectedPath && typeof source.lastSelectedPath === 'object' ? source.lastSelectedPath : {};
        const rawIndustry = String(source.industry || path.industry || '').trim();
        const rawSubcategory = String(source.subcategory || path.subcategory || '').trim();
        const rawLeaf = String(source.leafCategory || path.leaf || '').trim();
        const alias = aliasFor(rawIndustry);
        const mappedIndustry = alias?.defaultIndustry || rawIndustry;
        const mappedSubcategory = alias?.subcategories?.[rawSubcategory] || rawSubcategory;
        let group = getGroupByRef(source.categoryGroup || path.group || path.groupLabel);
        if (!group && alias?.groupText) group = taobaoCategoryGroups.find(item => item.label === alias.groupText);
        if (!group) group = getGroupForSelection(mappedIndustry, mappedSubcategory, rawLeaf, '');
        if (!group && rawIndustry) {
            group = taobaoCategoryGroups.find(item => item.firstOptions.some(first => first.items.some(second => second.name === mappedSubcategory || second.leaves.includes(rawLeaf))));
        }
        let first = getFirst(group, mappedIndustry);
        if (!first && group) first = group.firstOptions.find(item => item.items.some(second => second.name === mappedSubcategory || second.leaves.includes(rawLeaf))) || null;
        if (!first) return { group: group || null, industry: '', subcategory: '', leafCategory: '' };
        const second = getSecond(first, mappedSubcategory);
        const leaf = second?.leaves.includes(rawLeaf) ? rawLeaf : '';
        return { group, industry: first.name, subcategory: second?.name || '', leafCategory: leaf };
    };
    const currentGroup = () => getGroupForSelection(flow.industry, flow.subcategory, flow.leafCategory, flow.categoryGroup) || getGroupByRef(flow.categoryGroup);
    const currentFirst = () => getFirst(currentGroup(), flow.industry);
    const currentSecond = () => getSecond(currentFirst(), flow.subcategory);
    const selectedPath = () => [flow.industry, flow.subcategory, flow.leafCategory].filter(Boolean);

    function taobaoCategoryPathSnapshot() {
        const group = currentGroup();
        return flow.industry ? {
            group: group?.id || flow.categoryGroup || '',
            groupLabel: group?.label || '',
            industry: flow.industry,
            subcategory: flow.subcategory || '',
            leaf: flow.leafCategory || '',
        } : null;
    }

    function taobaoRenderCategories() {
        const group = currentGroup();
        if (group && flow.categoryGroup !== group.id) flow.categoryGroup = group.id;
        renderChoiceModules('industryModules', taobaoCategoryGroups.map((item, index) => ({
            value: item.id,
            label: item.label,
            icon: `fas ${groupIcons[index % groupIcons.length]}`,
            color: index % 2 ? '#2563EB' : '#FE2C55',
        })), group?.id || flow.categoryGroup, value => {
            const nextGroup = taobaoCategoryGroups.find(item => item.id === value);
            if (!nextGroup) return;
            const changed = flow.categoryGroup !== nextGroup.id;
            flow.categoryGroup = nextGroup.id;
            if (changed) {
                flow.industry = '';
                flow.subcategory = '';
                flow.leafCategory = '';
                resetCategoryProductData();
            }
            flow.lastSelectedPath = null;
            flow.menuOpen = true;
            saveSelectionState();
            taobaoRenderCategories();
            taobaoSyncCatalogSelection();
        });

        renderChoiceModules('industryCategoryModules', (group?.firstOptions || []).map(item => ({ value: item.name, label: item.name })), flow.industry, value => {
            if (flow.industry !== value || flow.categoryGroup !== group?.id) {
                flow.industry = value;
                flow.categoryGroup = group?.id || '';
                flow.subcategory = '';
                flow.leafCategory = '';
                resetCategoryProductData();
            }
            flow.lastSelectedPath = taobaoCategoryPathSnapshot();
            flow.menuOpen = true;
            saveSelectionState();
            taobaoRenderCategories();
            taobaoSyncCatalogSelection();
        }, !group);

        const first = currentFirst();
        renderChoiceModules('subcategoryModules', (first?.items || []).map(item => ({ value: item.name, label: item.name })), flow.subcategory, value => {
            const item = first?.items.find(candidate => candidate.name === value);
            if (!item) return;
            if (flow.subcategory !== value) {
                flow.subcategory = value;
                flow.leafCategory = '';
                resetCategoryProductData();
            }
            flow.lastSelectedPath = taobaoCategoryPathSnapshot();
            flow.menuOpen = true;
            saveSelectionState();
            taobaoRenderCategories();
            taobaoSyncCatalogSelection();
        }, !first);

        const second = currentSecond();
        renderChoiceModules('leafModules', (second?.leaves || []).map(value => ({ value, label: value })), flow.leafCategory, value => {
            if (flow.leafCategory !== value) {
                flow.leafCategory = value;
                resetCategoryProductData();
            }
            flow.lastSelectedPath = taobaoCategoryPathSnapshot();
            flow.menuOpen = false;
            saveSelectionState();
            taobaoRenderCategories();
            taobaoSyncCatalogSelection();
        }, !second);

        const menu = document.getElementById('categoryMegaMenu');
        if (menu) menu.classList.toggle('show', Boolean(group && flow.menuOpen));
        const activeGroup = document.querySelector('#industryModules .choice-module.active');
        const wrap = document.getElementById('cascadeSelects');
        if (activeGroup && wrap && menu) {
            const menuWidth = Math.min(980, Math.max(0, wrap.clientWidth - 24));
            const maxLeft = Math.max(0, wrap.clientWidth - menuWidth);
            const alignedLeft = Math.max(0, Math.min(activeGroup.offsetLeft, maxLeft));
            menu.style.setProperty('--mega-left', `${alignedLeft}px`);
        } else if (menu) {
            menu.style.removeProperty('--mega-left');
        }
        const groupHint = document.getElementById('categoryGroupHint');
        if (groupHint) groupHint.textContent = group ? `当前淘宝分类组：${group.label}` : '先选择淘宝分类组，再选择一级、二级或三级类目';
    }

    function taobaoSyncCatalogSelection() {
        const path = selectedPath();
        const current = path[path.length - 1] || '';
        flow.selectedCategories = current ? [current] : [];
        const periodFilter = document.getElementById('productPeriodFilter');
        const rankingFilter = document.getElementById('productRankingFilter');
        if (periodFilter) periodFilter.value = flow.period || '7';
        if (rankingFilter) rankingFilter.value = flow.ranking || 'weighted';
        const selectedCats = document.getElementById('selectedCats');
        if (selectedCats && current) {
            const group = currentGroup();
            const pathHtml = path.length > 1
                ? `<span class="selected-cat-path">${path.map((part, index) => `${index ? '<i class="fas fa-chevron-right"></i>' : ''}<span class="path-item ${index === path.length - 1 ? 'current' : ''}">${escapeHtml(part)}</span>`).join('')}</span>`
                : `<span class="selected-cat-path"><span class="path-item current">${escapeHtml(current)}</span></span>`;
            const groupHtml = group?.label ? `<span class="selected-cat-group"><i class="fas fa-sitemap"></i>${escapeHtml(group.label)}</span>` : '';
            selectedCats.innerHTML = `<span class="selected-cat-label"><i class="fas fa-tags"></i> 已选类目：</span>${groupHtml}${pathHtml}<span class="selected-cat-tag"><i class="fas fa-tag"></i> ${escapeHtml(current)} <i class="fas fa-xmark remove" title="逐级清除类目" onclick="clearSelectedLeaf(event)"></i></span>`;
            selectedCats.style.display = 'flex';
        } else if (selectedCats) {
            selectedCats.innerHTML = '';
            selectedCats.style.display = 'none';
        }
        const resultArea = document.getElementById('productResultArea');
        if (resultArea && resultArea.style.display !== 'none' && flow.productBase.length) filterProducts();
    }

    function taobaoClearSelectedLeaf(event) {
        event?.stopPropagation();
        if (flow.leafCategory) {
            flow.leafCategory = '';
        } else if (flow.subcategory) {
            flow.subcategory = '';
        } else {
            flow.industry = '';
            flow.categoryGroup = '';
        }
        if (!flow.industry) {
            flow.subcategory = '';
            flow.leafCategory = '';
        }
        flow.lastSelectedPath = taobaoCategoryPathSnapshot();
        flow.menuOpen = Boolean(flow.categoryGroup || flow.industry);
        resetCategoryProductData();
        saveSelectionState();
        taobaoRenderCategories();
        taobaoSyncCatalogSelection();
    }

    function taobaoCloseCategoryMenuOnOutsideClick(event) {
        if (!flow.menuOpen) return;
        if (event?.target?.closest?.('#cascadeSelects')) return;
        flow.menuOpen = false;
        document.getElementById('categoryMegaMenu')?.classList.remove('show');
    }

    function taobaoResetCategoryProductData() {
        previousResetCategoryProductData();
        delete flow.__taobaoProductSource;
        const resultArea = document.getElementById('productResultArea');
        if (resultArea) resultArea.style.display = 'none';
    }

    function withExcelRecord(product) {
        const key = String(product?.name || '').trim();
        const record = typeof EXCEL_BY_NAME !== 'undefined' ? EXCEL_BY_NAME.get(key) : null;
        return record ? { ...product, ...record } : (product || {});
    }
    function normalizeProduct(product, index = 0) {
        const source = withExcelRecord(product);
        const rawPath = Array.isArray(source.categoryPath) ? source.categoryPath : [];
        let industry = String(rawPath[0] || source.category || '').trim();
        let subcategory = String(rawPath[1] || source.subcategory || '').trim();
        let leafCategory = String(rawPath[2] || source.leafCategory || '').trim();
        const alias = aliasFor(industry);
        if (alias) {
            industry = alias.defaultIndustry || industry;
            subcategory = alias.subcategories?.[subcategory] || subcategory;
        }
        if (!industry && flow.industry) industry = flow.industry;
        if (!subcategory && flow.subcategory) subcategory = flow.subcategory;
        if (!leafCategory && flow.leafCategory) leafCategory = flow.leafCategory;
        const categoryGroup = String(source.categoryGroup || source.groupId || source.group || '').trim();
        const group = getGroupForSelection(industry, subcategory, leafCategory, categoryGroup) || currentGroup();
        return {
            ...source,
            category: industry,
            subcategory,
            leafCategory,
            categoryPath: [industry, subcategory, leafCategory],
            categoryGroup: categoryGroup || group?.id || '',
            categoryGroupLabel: source.categoryGroupLabel || group?.label || '',
        };
    }
    function normalizePool(pool) {
        return (Array.isArray(pool) ? pool : []).map((product, index) => normalizeProduct(product, index));
    }
    function productMatchesSelection(product) {
        const item = normalizeProduct(product);
        if (!flow.industry) return true;
        const hasPath = Boolean(item.category || item.subcategory || item.leafCategory);
        if (!hasPath) return true;
        if (flow.leafCategory) {
            return item.leafCategory === flow.leafCategory
                && (!item.subcategory || item.subcategory === flow.subcategory)
                && (!item.category || item.category === flow.industry);
        }
        if (flow.subcategory) {
            return item.subcategory === flow.subcategory
                && (!item.category || item.category === flow.industry);
        }
        return item.category === flow.industry;
    }

    function taobaoCreateLocalProductPool() {
        const group = currentGroup();
        if (flow.industry === '食品' && typeof EXCEL_PRODUCT_DATA !== 'undefined') {
            return normalizePool(EXCEL_PRODUCT_DATA.map(item => ({
                ...item,
                category: '食品',
                categoryPath: ['食品', item.subcategory || '', item.leafCategory || ''],
                categoryGroup: group?.id || '',
                categoryGroupLabel: group?.label || '',
            })));
        }
        return normalizePool(previousCreateLocalProductPool());
    }

    function taobaoFilterProducts() {
        const source = Array.isArray(flow.__taobaoProductSource) && flow.__taobaoProductSource.length
            ? flow.__taobaoProductSource
            : flow.productBase;
        if (!Array.isArray(source) || !source.length) {
            previousFilterProducts();
            return;
        }
        const normalized = normalizePool(source);
        flow.__taobaoProductSource = normalized;
        flow.productBase = normalized.filter(productMatchesSelection);
        flow.selectedProducts = normalizePool(flow.selectedProducts);
        previousFilterProducts();
        flow.productBase = normalizePool(flow.productBase);
        flow.products = normalizePool(flow.products);
    }

    function taobaoRenderProducts() {
        if (Array.isArray(flow.apiProducts) && flow.apiProducts.length) {
            flow.apiProducts = normalizePool(flow.apiProducts).filter(productMatchesSelection);
        }
        previousRenderProducts();
        const normalized = normalizePool(flow.productBase);
        flow.__taobaoProductSource = normalized;
        flow.productBase = normalized.filter(productMatchesSelection);
        flow.selectedProducts = normalizePool(flow.selectedProducts);
        previousFilterProducts();
        flow.productBase = normalizePool(flow.productBase);
        flow.products = normalizePool(flow.products);
    }

    function taobaoRestoreSelectionState() {
        previousRestoreSelectionState();
        const raw = localStorage.getItem(FLOW_STORAGE_KEY) || '';
        let saved = null;
        try { saved = JSON.parse(raw || 'null'); } catch (_) { saved = null; }
        if (!saved || typeof saved !== 'object') {
            flow.categoryGroup = '';
            return;
        }
        const resolved = resolveSavedCategory(saved);
        flow.categoryGroup = resolved.group?.id || '';
        flow.industry = resolved.industry;
        flow.subcategory = resolved.subcategory;
        flow.leafCategory = resolved.leafCategory;
        flow.lastSelectedPath = taobaoCategoryPathSnapshot();
        if (flow.productBase.length) flow.productBase = normalizePool(flow.productBase);
        if (flow.products.length) flow.products = normalizePool(flow.products);
        if (flow.selectedProducts.length) flow.selectedProducts = normalizePool(flow.selectedProducts);
    }

    // 替换旧目录渲染/状态逻辑，保留原有选品、榜单、封面和后续流程函数。
    renderCategories = taobaoRenderCategories;
    syncCatalogSelection = taobaoSyncCatalogSelection;
    clearSelectedLeaf = taobaoClearSelectedLeaf;
    closeCategoryMenuOnOutsideClick = taobaoCloseCategoryMenuOnOutsideClick;
    resetCategoryProductData = taobaoResetCategoryProductData;
    categoryPathSnapshot = taobaoCategoryPathSnapshot;
    restoreSelectionState = taobaoRestoreSelectionState;
    createLocalProductPool = taobaoCreateLocalProductPool;
    filterProducts = taobaoFilterProducts;
    renderProducts = taobaoRenderProducts;
    window.renderCategories = taobaoRenderCategories;
    window.syncCatalogSelection = taobaoSyncCatalogSelection;
    window.clearSelectedLeaf = taobaoClearSelectedLeaf;
    window.closeCategoryMenuOnOutsideClick = taobaoCloseCategoryMenuOnOutsideClick;
    window.resetCategoryProductData = taobaoResetCategoryProductData;
    window.categoryPathSnapshot = taobaoCategoryPathSnapshot;
    window.restoreSelectionState = taobaoRestoreSelectionState;
    window.createLocalProductPool = taobaoCreateLocalProductPool;
    window.filterProducts = taobaoFilterProducts;
    window.renderProducts = taobaoRenderProducts;

    // 页面原有标题下方增加一个轻量的分类组提示，不改变原有布局结构。
    const addCategoryGroupHint = () => {
        const wrap = document.getElementById('cascadeSelects');
        if (!wrap || document.getElementById('categoryGroupHint')) return;
        const hint = document.createElement('div');
        hint.id = 'categoryGroupHint';
        hint.className = 'category-group-hint';
        wrap.insertBefore(hint, wrap.firstChild);
    };
    document.addEventListener('DOMContentLoaded', () => {
        addCategoryGroupHint();
        requestAnimationFrame(() => {
            taobaoRenderCategories();
            taobaoSyncCatalogSelection();
        });
    });
})();
