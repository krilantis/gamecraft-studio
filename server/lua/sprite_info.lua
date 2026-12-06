-- GameCraft Lua Library: sprite_info.lua
-- Params: input=<path.aseprite|png>
local p = app.params or {}
local input = p["input"]
if not input or input == "" then
  error("sprite_info.lua requires input param")
end

local spr = app.open(input)
if not spr then
  error("Failed to open sprite: " .. input)
end

local layers = {}
for _, l in ipairs(spr.layers) do
  table.insert(layers, "\"" .. l.name:gsub("\"", "\\\"") .. "\"")
end
local tags = {}
for _, t in ipairs(spr.tags) do
  table.insert(tags, "{\"name\":\"" .. t.name:gsub("\"", "\\\"") .. "\",\"from\":" .. t.fromFrame.frameNumber .. ",\"to\":" .. t.toFrame.frameNumber .. "}")
end

print("GAMECRAFT_ASEPRITE_JSON:{\"ok\":true,\"width\":" .. spr.width .. ",\"height\":" .. spr.height .. ",\"frames\":" .. #spr.frames .. ",\"layers\":[" .. table.concat(layers, ",") .. "],\"tags\":[" .. table.concat(tags, ",") .. "]}")
