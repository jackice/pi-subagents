# 生产替换记录 20261203-133434

- 备份：/Users/jackice/.pi/agent/npm/node_modules/@jackice/pi-subagents.bak-20261203-133434
- 包：/tmp/prod-install/jackice-pi-subagents-0.1.0.tgz
- sha256：d5be3fd909a16cf32694461c71395a282c75b362fcd8fcbccc863bb304ae5d35
- 安装后校验：bundle 含 sdd init/bind/reuse；package.json dependencies={"@jackice/pi-ui":"^0.9.3"}
- 回滚：停任务后 rm -rf 生产目录并将备份目录改回原名，重启 Pi
