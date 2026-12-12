#!/usr/bin/env ruby
# Adds the CaffeinateWidget extension target to ios/App/App.xcodeproj and embeds it in the app, so the project
# file never has to be edited by hand. Safe to re-run: it does nothing once the target exists.
#
#   gem install --user-install xcodeproj
#   ruby ios/add-widget.rb
require "xcodeproj"

PROJECT = File.expand_path("App/App.xcodeproj", __dir__)
NAME = "CaffeinateWidget"
BUNDLE_ID = "com.yousephelkhouly.caffeinate.widget"
TEAM = "WD3DUY4QH4"
IOS = "16.0"

project = Xcodeproj::Project.open(PROJECT)
app = project.targets.find { |t| t.name == "App" } or abort "No App target"
if project.targets.any? { |t| t.name == NAME }
  puts "#{NAME} is already in the project"
  exit
end

widget = project.new_target(:app_extension, NAME, :ios, IOS, nil, :swift)

group = project.main_group.new_group(NAME, NAME)
sources = Dir[File.join(File.dirname(PROJECT), NAME, "*.swift")].sort.map { |f| group.new_file(File.basename(f)) }
widget.add_file_references(sources)
group.new_file("Info.plist")
# Swift links WidgetKit and SwiftUI on import, so the target lists no frameworks: a listed one is pinned to the
# SDK of whichever Xcode ran this script, which breaks the build on a newer one.
widget.frameworks_build_phase.files.dup.each do |f|
  ref = f.file_ref
  f.remove_from_project
  ref&.remove_from_project
end
project.frameworks_group.remove_from_project if project.frameworks_group.children.empty?

widget.build_configurations.each do |c|
  s = c.build_settings
  s["PRODUCT_BUNDLE_IDENTIFIER"] = BUNDLE_ID
  s["PRODUCT_NAME"] = "$(TARGET_NAME)"
  s["INFOPLIST_FILE"] = "#{NAME}/Info.plist"
  s["GENERATE_INFOPLIST_FILE"] = "NO"
  s["IPHONEOS_DEPLOYMENT_TARGET"] = IOS
  s["DEVELOPMENT_TEAM"] = TEAM
  s["CODE_SIGN_STYLE"] = "Automatic"
  s["MARKETING_VERSION"] = app.build_settings(c.name)["MARKETING_VERSION"]
  s["CURRENT_PROJECT_VERSION"] = app.build_settings(c.name)["CURRENT_PROJECT_VERSION"]
  s["SKIP_INSTALL"] = "YES"
  s["SWIFT_VERSION"] = "5.0"
  s["TARGETED_DEVICE_FAMILY"] = "1"
  s["LD_RUNPATH_SEARCH_PATHS"] = ["$(inherited)", "@executable_path/Frameworks", "@executable_path/../../Frameworks"]
  s["ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME"] = ""
  s["ASSETCATALOG_COMPILER_WIDGET_BACKGROUND_COLOR_NAME"] = ""
  s.delete("CODE_SIGN_IDENTITY")
end

# The app builds the widget first and copies it into its PlugIns folder.
app.add_dependency(widget)
embed = app.new_copy_files_build_phase("Embed Foundation Extensions")
embed.dst_subfolder_spec = "13"
embed.dst_path = ""
embed.add_file_reference(widget.product_reference).settings = { "ATTRIBUTES" => ["RemoveHeadersOnCopy"] }

project.save
puts "Added #{NAME} (#{BUNDLE_ID}) and embedded it in App"
