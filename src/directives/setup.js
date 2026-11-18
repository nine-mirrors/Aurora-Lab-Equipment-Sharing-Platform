import spotlight from './spotlight'
import tilt from './tilt'
import hoverTip from './hoverTip'

export function setupDirectives(app) {
  app.directive('spotlight', spotlight)
  app.directive('tilt', tilt)
  app.directive('hover-tip', hoverTip)
}
