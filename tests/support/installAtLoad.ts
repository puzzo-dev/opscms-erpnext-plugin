import { installFakePlatform } from './fakePlatform'

// Imported before any module of the plugin that asks the platform for something while it loads.
installFakePlatform()
