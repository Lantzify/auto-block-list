using Umbraco.Cms.Core.Cache;
using Umbraco.Cms.Core.Events;
using AutoBlockList.Constants;
using Umbraco.Cms.Core.Notifications;

namespace AutoBlockList.Notifications
{
    public class ContentTypeChangedClearCacheHandler : INotificationHandler<ContentTypeChangedNotification>
    {
        private readonly IAppPolicyCache _runtimeCache;
        public ContentTypeChangedClearCacheHandler(AppCaches appCaches)
        {
            _runtimeCache = appCaches.RuntimeCache;
        }

        public void Handle(ContentTypeChangedNotification notification)
        {
            _runtimeCache.Clear(AutoBlockListConstants.NCStatusCacheKey);
            _runtimeCache.Clear(AutoBlockListConstants.MacroStatusCacheKey);
        }
    }
}
