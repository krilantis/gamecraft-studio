-- GameCraft Lua Library: palette_lock.lua (report-only; never modifies art)
-- Params: input=<path.aseprite|png>, palette=#112233,#ffffff,...
local p = app.params or {}
local input = p["input"]
local paletteStr = p["palette"] or ""
if not input or input == "" then
  error("palette_lock.lua requires input param")
end

local spr = app.open(input)
if not spr then
  error("Failed to open sprite: " .. input)
end

local allowed = {}
if paletteStr ~= "" then
  for token in string.gmatch(paletteStr, "[^,]+") do
    local clean = token:match("^%s*(.-)%s*$"):lower()
    if clean:sub(1, 1) ~= "#" then clean = "#" .. clean end
    allowed[clean] = true
  end
else
  local pal = spr.palettes[1]
  for i = 0, #pal - 1 do
    local c = pal:getColor(i)
    local hex = string.format("#%02x%02x%02x", c.red, c.green, c.blue)
    allowed[hex] = true
  end
end

local used = {}
local offPalette = 0
local partialAlpha = 0
local img = Image(spr.width, spr.height, ColorMode.RGB)
img:drawSprite(spr, 1)

for y = 0, img.height - 1 do
  for x = 0, img.width - 1 do
    local px = img:getPixel(x, y)
    local a = app.pixelColor.rgbaA(px)
    if a > 0 then
      if a < 255 then partialAlpha = partialAlpha + 1 end
      local hex = string.format("#%02x%02x%02x", app.pixelColor.rgbaR(px), app.pixelColor.rgbaG(px), app.pixelColor.rgbaB(px))
      used[hex] = true
      if not allowed[hex] then
        offPalette = offPalette + 1
      end
    end
  end
end

local ghosts = 0
for hex, _ in pairs(allowed) do
  if not used[hex] then ghosts = ghosts + 1 end
end

local clean = (offPalette == 0 and partialAlpha == 0)
print("GAMECRAFT_ASEPRITE_JSON:{\"ok\":true,\"clean\":" .. tostring(clean) .. ",\"offPalettePixels\":" .. offPalette .. ",\"partialAlphaPixels\":" .. partialAlpha .. ",\"ghostPaletteEntries\":" .. ghosts .. "}")
