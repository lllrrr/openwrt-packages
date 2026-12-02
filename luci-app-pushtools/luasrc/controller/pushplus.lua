module("luci.controller.pushplus", package.seeall)

function index()
	if not nixio.fs.access("/etc/config/pushplus") then
		return
	end

	entry({"admin", "services", "pushplus"}, cbi("pushplus"), _("PushPlus 推送"), 60).dependent = true
	entry({"admin", "services", "pushplus", "online"}, call("action_online"), _("在线设备"), 10).leaf = true
end

local function esc(s)
	s = tostring(s or "")
	s = s:gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;"):gsub('"', "&quot;")
	return s
end

local function router_ip()
	local f = io.popen("ip -4 addr show br-lan 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1 | head -n1")
	local ip = f and f:read("*l") or ""
	if f then f:close() end
	return (ip ~= "") and ip or _("未知")
end

-- 在线设备页面：HTML 表格展示 名称 / MAC / IP / 接口 / 在线时间
function action_online()
	local rows = {}
	local f = io.popen("/etc/pushplus/pushplus.sh devices 2>/dev/null")
	if f then
		for line in f:lines() do
			local name, alias, mac, ip, iface, sec, dur =
				line:match("^(.-)\t(.-)\t(.-)\t(.-)\t(.-)\t(.-)\t(.-)$")
			if mac and mac ~= "" then
				rows[#rows + 1] = {
					name  = name,
					alias = alias,
					mac   = mac,
					ip    = ip,
					iface = iface,
					dur   = dur
				}
			end
		end
		f:close()
	end

	luci.http.prepare_content("text/html; charset=utf-8")

	local h = {}
	h[#h + 1] = '<div class="cbi-section">'
	h[#h + 1] = '<div class="cbi-section-node">'
	h[#h + 1] = '<h3 style="margin:0 0 10px">' .. _("在线设备列表") .. '</h3>'
	h[#h + 1] = '<div class="cbi-section-descr">'
	h[#h + 1] = _("路由器 IP") .. "：" .. esc(router_ip()) ..
		" ｜ " .. _("在线设备") .. "：" .. #rows .. " " .. _("台") ..
		" ｜ " .. _("数据由后台每 30 秒轮询，刷新页面即可更新")
	h[#h + 1] = '</div>'

	h[#h + 1] = '<div class="table"><table class="cbi-section-table">'
	h[#h + 1] = '<thead><tr>'
	h[#h + 1] = '<th class="cbi-section-table-cell">' .. _("设备名称") .. '</th>'
	h[#h + 1] = '<th class="cbi-section-table-cell">' .. _("MAC 地址") .. '</th>'
	h[#h + 1] = '<th class="cbi-section-table-cell">' .. _("IP 地址") .. '</th>'
	h[#h + 1] = '<th class="cbi-section-table-cell">' .. _("接口") .. '</th>'
	h[#h + 1] = '<th class="cbi-section-table-cell">' .. _("在线时间") .. '</th>'
	h[#h + 1] = '</tr></thead><tbody>'

	if #rows == 0 then
		h[#h + 1] = '<tr><td class="cbi-section-table-cell" colspan="5">' ..
			_("暂无在线设备") .. '</td></tr>'
	else
		for _, r in ipairs(rows) do
			h[#h + 1] = '<tr class="cbi-section-table-row">'
			h[#h + 1] = '<td class="cbi-section-table-cell">' ..
				'<span class="status-tag positive">●</span> ' .. esc(r.name) .. '</td>'
			h[#h + 1] = '<td class="cbi-section-table-cell">' .. esc(r.mac) .. '</td>'
			h[#h + 1] = '<td class="cbi-section-table-cell">' .. esc(r.ip) .. '</td>'
			h[#h + 1] = '<td class="cbi-section-table-cell">' .. esc(r.iface) .. '</td>'
			h[#h + 1] = '<td class="cbi-section-table-cell">' .. esc(r.dur) .. '</td>'
			h[#h + 1] = '</tr>'
		end
	end

	h[#h + 1] = '</tbody></table></div>'
	h[#h + 1] = '</div></div>'

	luci.http.write(table.concat(h, "\n"))
end
