-- GameCraft Lua Library: border_check.lua (report-only; never modifies art)
-- Params: input=<path.aseprite|png>
local p = app.params or {}
local input = p["input"]
if not input or input == "" then
  error("border_check.lua requires input param")
end

local spr = app.open(input)
if not spr then
  error("Failed to open sprite: " .. input)
end

local partialAlpha = 0
local borderOpaque = 0
local samples = {}
local img = Image(spr.width, spr.height, ColorMode.RGB)
img:drawSprite(spr, 1)

for y = 0, img.height - 1 do
  for x = 0, img.width - 1 do
    local px = img:getPixel(x, y)
    local a = app.pixelColor.rgbaA(px)
    if a > 0 and a < 255 then
      partialAlpha = partialAlpha + 1
      if #samples < 12 then
        table.insert(samples, "[" .. x .. "," .. y .. "," .. a .. "]")
      end
    end
    if a > 0 and (x == 0 or y == 0 or x == img.width - 1 or y == img.height - 1) then
      borderOpaque = borderOpaque + 1
    end
  end
end

local clean = (partialAlpha == 0)
print("GAMECRAFT_ASEPRITE_JSON:{\"ok\":true,\"clean\":" .. tostring(clean) .. ",\"partialAlphaPixels\":" .. partialAlpha .. ",\"borderOpaquePixels\":" .. borderOpaque .. ",\"samples\":[" .. table.concat(samples, ",") .. "]}")
