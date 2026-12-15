using Umbraco.Cms.Core.Cache;
using AutoBlockList.Constants;
using Umbraco.Cms.Core.Events;
using Umbraco.Cms.Core.Notifications;

namespace AutoBlockList.Notifications
{
    public class ContentClearCacheHandler : INotificationHandler<ContentTreeChangeNotification>
    {
        private readonly IAppPolicyCache _runtimeCache;
        public ContentClearCacheHandler(AppCaches appCaches)
        {
            _runtimeCache = appCaches.RuntimeCache;
        }

		// Save, publish, move, trash and delete all end up here.
		public void Handle(ContentTreeChangeNotification notification)
		{
			_runtimeCache.Clear(AutoBlockListConstants.NCStatusCacheKey);
			_runtimeCache.Clear(AutoBlockListConstants.MacroStatusCacheKey);
		}
	}
}
