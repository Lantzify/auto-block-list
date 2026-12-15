using Umbraco.Cms.Core.Cache;
using AutoBlockList.Constants;
using Umbraco.Cms.Core.Events;
using Umbraco.Cms.Core.Notifications;

namespace AutoBlockList.Notifications
{
    public class ContentClearCacheHandler : INotificationHandler<ContentTreeChangeNotification>,
														INotificationHandler<ContentSavedNotification>,
														INotificationHandler<ContentDeletedNotification>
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

		public void Handle(ContentSavedNotification notification)
		{
			if (notification.SavedEntities.Any(x => x.Properties.Any(p => AutoBlockListConstants.RichTextEditor_Block_Alias.Contains(p.PropertyType.PropertyEditorAlias))))
				_runtimeCache.ClearByKey("AutoBlockListContentTypesTinyMCE_Page_");
		}

		public void Handle(ContentDeletedNotification notification)
		{
			if (notification.DeletedEntities.Any(x => x.Properties.Any(p => AutoBlockListConstants.RichTextEditor_Block_Alias.Contains(p.PropertyType.PropertyEditorAlias))))
				_runtimeCache.ClearByKey("AutoBlockListContentTypesTinyMCE_Page_");
		}
	}
}
