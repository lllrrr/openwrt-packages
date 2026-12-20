f = SimpleForm("vnt1")
f.reset = false
f.submit = false
f:append(Template("vnt1/vnts_log"))
return f
