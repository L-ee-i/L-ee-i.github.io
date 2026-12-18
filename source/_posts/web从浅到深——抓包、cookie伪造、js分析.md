---
link: https://blog.csdn.net/2403_88102829/article/details/166471465
title: web从浅到深——抓包/cookie伪造/js分析
description: 文章浏览阅读373次，点赞2次，收藏4次。本文围绕Web渗透测试三大核心技能展开：使用Burp Suite抓包并篡改Cookie和X-Forwarded-For实现权限提升；通过Base64与MD5逆向分析Visitor Cookie结构，完成编号伪造；对混淆JS进行解包与逻辑还原，提取用户名密码并追踪认证接口。所有案例均基于本地靶场，强调服务端信任机制缺陷与客户端可控数据的风险。
keywords: flask,python,后端,前端,php,web
author: Le_ee
date: 2026-09-23T04:06:55.000Z
publisher: CSDN博客
stats: paragraph=101 sentences=73, words=263
---

<meta name="referrer" content="no-referrer"/>

## 一：bp抓包改参

这道题的页面只弹出一句 Only allowed access by local address~。乍看像是服务端真的检查了访问来源，实际抓包后会发现，身份和来源都取自客户端可控字段。

![](https://i-blog.csdnimg.cn/direct/96e50665c72f432d8ad736e6a42f4564.png)

![](https://i-blog.csdnimg.cn/direct/1f038bf4b34e4d36b829aa92496a5bcb.png)

### 先看响应

环境：本地靶场 http://192.168.145.1:8101/。

看响应头

![](https://i-blog.csdnimg.cn/direct/aa2dad5a502647938f8187009debc215.png)

Set-Cookie: isadmin=0

isadmin 显然是身份标记。既然它保存在 Cookie 中，浏览器每次请求都会把它带回服务器，而客户端也可以直接修改它。

页面给出的"本地地址"提示，则让我想到另一类常见错误：服务端直接信任 X-Forwarded-For。这个请求头本来用于代理转发来源地址，但在没有可信代理边界时，客户端可以随意填写。

### 构造请求
在 Burp Repeater 中改两处：

Cookie: isadmin=1
X-Forwarded-For: 127.0.0.1

重新发送后，服务端同时把请求识别为"管理员"和"本地来源"，页面返回 flag。

![](https://i-blog.csdnimg.cn/direct/a1dc4345c7204e05815979e4da59bd52.png)

![](https://i-blog.csdnimg.cn/direct/f96aea2c06dd43a291f85e32963fc3a3.png)

![](https://i-blog.csdnimg.cn/direct/c49ced9a6e1e446ca915d152c066576d.png)

用 curl 复现也很直接：

curl -i \
-H "Cookie: isadmin=1" \
-H "X-Forwarded-For: 127.0.0.1" \
http://192.168.145.1:8101/

在真实部署中，如果应用位于反向代理后方，可以只信任由固定代理写入的转发头，并在入口处覆盖客户端自带的同名字段；如果没有代理，应使用连接层看到的真实来源地址。管理员身份则应由服务端 Session 或可靠签名的令牌确认。

### 小结
先从响应头找身份线索，再根据页面提示判断来源校验点。前端 alert 只是提示，真正值得看的始终是完整 HTTP 请求与服务端的信任逻辑。

## 二：Cookie身份伪造

题目说第 1234567890 位访客可以获奖，而页面显示当前是第 2699 位。

环境：本地靶场 http://192.168.145.1:8102/。

![](https://i-blog.csdnimg.cn/direct/47ca1e3f69464c608a73d893e7239760.png)
图 1

### 抓包，识别 Cookie 的结构
![](https://i-blog.csdnimg.cn/direct/94034b1005a4432286b80f23ba3088b3.png)

图 2

抓包后能看到：

Cookie: Visitor=MjY5OTowNDE1NzQwZWFhNGQ5ZGVjYmM4ZGEwMDFkM2ZkODA1Zg%3D%3D

末尾的 %3D%3D 是 URL 编码后的 ==，很像 Base64 的补位符。先 URL 解码，再做 Base64 解码，得到：

2699:0415740eaa4d9decbc8da001d3fd805f

后半段是 32 位十六进制字符串。计算后可以确认，它正是 md5("2699")。因此 Cookie 的格式是：

Base64(访客编号 + ":" + MD5(访客编号))

![](https://i-blog.csdnimg.cn/direct/bdedbb6e0c174954a3ccb5b7830368e1.png)

图 3

![](https://i-blog.csdnimg.cn/direct/83470bc9d9454f9ea32d5af40f237d64.png)

图 4

这里的 MD5 没有密钥，任何人都能重新计算，所以它并不是有效签名。

### 伪造中奖编号
目标编号为 1234567890：

MD5("1234567890") = e807f1fcf82d132f9bb018ca6738a19f

拼接原文：

1234567890:e807f1fcf82d132f9bb018ca6738a19f

![](https://i-blog.csdnimg.cn/direct/d6cd6285b2f04b469354c4545cc4da60.png)

图 5

![](https://i-blog.csdnimg.cn/direct/869e937b5d37452a9e7bc4a74bf93f94.png)

图 6

再做 Base64 编码：

MTIzNDU2Nzg5MDplODA3ZjFmY2Y4MmQxMzJmOWJiMDE4Y2E2NzM4YTE5Zg==

将其写回 Visitor Cookie 后重新请求，页面出现 You Got IT，说明中奖判断已经通过。

### 漏洞本质
Base64 只是编码，不能防篡改；普通 MD5 也不能证明数据来自服务器，因为攻击者知道原文后可以生成同样的摘要。

更合适的做法是把访客状态保存在服务端 Session 中。确实需要让客户端携带状态时，应使用带服务端密钥的 HMAC 或成熟的签名令牌方案，并同时考虑过期时间、重放和密钥轮换。

![](https://i-blog.csdnimg.cn/direct/d63c234d4452488e9d3405d39758dfd4.png)

图 7

![](https://i-blog.csdnimg.cn/direct/78a58b897f5b47278fefa95d973e27f3.png)

图 8

### 小结
遇到看似随机的 Cookie，可以先观察字符集、长度、分隔符和补位特征。能解码不等于存在漏洞，真正的问题是：客户端修改内容以后，能不能独立生成一份仍被服务器接受的"校验值"。

## 三：JS分析

这道题的登录页面很普通，但认证线索几乎全写在前端。混淆代码看起来复杂，拆开后其实只是几次字符串截取和拼接。

环境：本地靶场 http://192.168.145.1:8103/。

### 找到外部脚本
![](https://i-blog.csdnimg.cn/direct/64e552907a9f4db180e6ac46d531e27c.png)

![](https://i-blog.csdnimg.cn/direct/e680567bae80459889a7754706644d77.png)

![](https://i-blog.csdnimg.cn/direct/2374447858404acd89c6ad16c3918a86.png)

查看页面源代码，可以看到加载了 check.js。直接访问这个文件后，内容以类似下面的结构开头：

eval(function(p,a,c,k,e,d){/* ... */}("...",62,113,"...".split("|"),0,{}))

这是 Dean Edwards Packer 的常见形式：外层 eval、以 | 分隔的字符串表，以及 Base62 索引替换。

处理这类代码不必一上来逐字符阅读。可以在隔离环境里把最外层 eval 改成 console.log，让它输出解包后的代码；也可以使用离线 unpacker。注意不要直接执行来源不明的脚本。

### 还原用户名与密码
![](https://i-blog.csdnimg.cn/direct/5b9d67f88e354a0e8c23d671555e4543.png)

![](https://i-blog.csdnimg.cn/direct/dd8882e077324087b3ba91bc07c6c7ef.png)

![](https://i-blog.csdnimg.cn/direct/01e45058b0e3447faac165a94f709ae1.png)

解包后，按钮事件里还有一层 eval(unescape("..."))。继续做 URL 解码，可以看到用户名和密码的生成逻辑。

用户名部分：

strKey3 = String.fromCharCode(71,48,111,100,33) // G0od!

strKey1 = "JaVa3C41ptIsAGo0DStAff"
strKey2 = "CaNUknOWThIsK3y"

按原逻辑计算：

![](https://i-blog.csdnimg.cn/direct/6340dd0c1d704d9eb0e933389753584f.png)

![](https://i-blog.csdnimg.cn/direct/03e48b0d7e6442f0bc1fee31e739d4c0.png)

图 8

strKey1.toLowerCase().substring(0, 15) = java3c41ptisago
strKey2.substring(2, 6) = NUkn
拼接后转大写并截取前 15 位 = JAVA3C41PTISAGO
最终用户名 = G0od!JAVA3C41PTISAGO

密码来自：

![](https://i-blog.csdnimg.cn/direct/ce70dd83a5a847e8be6f1f58ef2aa48b.png)

![](https://i-blog.csdnimg.cn/direct/3bed86baebdd4364bc60770c63495863.png)

图 10

strKey4 = "Java_Scr1pt_Pa4sW0rd_K3y_H3re"

根据脚本中的下标计算，最终得到：

1pt_Pa4sW0rd_K3y_H3re

填入页面后提示 Login Success!。

### 继续跟进页面线索
![](https://i-blog.csdnimg.cn/direct/612fbfb83186430da1d26dca10f7dd6c.png)

![](https://i-blog.csdnimg.cn/direct/448d8b8f381b40c6932aa1d48a750d01.png)

![](https://i-blog.csdnimg.cn/direct/3a4fd14dd1214c1481dfccc3a02cbc00.png)

登录成功后页面看似全黑，全选文本后能发现一段 Base64。解码得到文件名：

key_Ch3ck_.txt

访问该文件，又得到下一层路径 Ch3ck_Au7h.php。不带参数访问时，页面提示用户名错误。结合前端变量名，可以推断接口接收 uname 和 upass：

/Ch3ck_Au7h.php?uname=G0od%21JAVA3C41PTISAGO&upass=1pt_Pa4sW0rd_K3y_H3re

两个参数都正确后，页面返回 flag。

### 小结
![](https://i-blog.csdnimg.cn/direct/e13a7a4dcaa04a0591ae6148a81e84d0.png)

图 14

前端代码对访问者完全可见，混淆只能增加阅读成本，不能保护凭据或认证逻辑。这个题目的利用链也提醒我：遇到文件名、接口名和参数名，不要只记下来，要顺着访问并观察不同输入对应的响应差异。
