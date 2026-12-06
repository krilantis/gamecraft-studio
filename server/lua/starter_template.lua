-- GameCraft Lua Library: starter_template.lua
-- Params (passed via --script-param before --script):
--   kind=character|prop, width=32, height=32, output=<path.aseprite>, palette=#111111,#ffffff,...
local p = app.params or {}
local kind = p["kind"] or "character"
local width = tonumber(p["width"]) or 32
local height = tonumber(p["height"]) or 32
local output = p["output"]
local paletteStr = p["palette"] or "#0f172a,#f8fafc,#38bdf8,#4ade80,#facc15,#f43f5e"

if not output or output == "" then
  error("starter_template.lua requires output param")
end

local function parseHex(hex)
  local h = hex:gsub("^#", "")
  if #h ~= 6 then return nil end
  local r = tonumber(h:sub(1, 2), 16)
  local g = tonumber(h:sub(3, 4), 16)
  local b = tonumber(h:sub(5, 6), 16)
  if not r or not g or not b then return nil end
  return Color{ r = r, g = g, b = b, a = 255 }
end

local spr = Sprite(width, height, ColorMode.RGB)
local colors = {}
for token in string.gmatch(paletteStr, "[^,]+") do
  local c = parseHex(token:match("^%s*(.-)%s*$"))
  if c then table.insert(colors, c) end
end
if #colors > 0 then
  local pal = Palette(#colors)
  for i, c in ipairs(colors) do
    pal:setColor(i - 1, c)
  end
  spr:setPalette(pal)
end

if kind == "prop" then
  spr.layers[1].name = "shadow"
  local subj = spr:newLayer()
  subj.name = "subject"
  spr.frames[1].duration = 0.1
else
  spr.layers[1].name = "base"
  for _, lname in ipairs({ "gear", "weapon", "effect" }) do
    local lyr = spr:newLayer()
    lyr.name = lname
  end
  spr.frames[1].duration = 0.12
  for i = 2, 10 do
    local f = spr:newEmptyFrame()
    f.duration = 0.12
  end
  local tagDefs = {
    { "idle", 1, 2 },
    { "walk", 3, 4 },
    { "attack", 5, 6 },
    { "hurt", 7, 8 },
    { "death", 9, 10 }
  }
  for _, td in ipairs(tagDefs) do
    local tag = spr:newTag(td[2], td[3])
    tag.name = td[1]
  end
end

spr:saveAs(output)
print("GAMECRAFT_ASEPRITE_JSON:{\"ok\":true,\"kind\":\"" .. kind .. "\",\"width\":" .. width .. ",\"height\":" .. height .. ",\"frames\":" .. #spr.frames .. ",\"layers\":" .. #spr.layers .. "}")
