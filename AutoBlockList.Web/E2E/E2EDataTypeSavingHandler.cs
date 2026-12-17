using Umbraco.Cms.Core.Events;
using Umbraco.Cms.Core.Notifications;
using Umbraco.Cms.Core.Services;

namespace AutoBlockList.Web.E2E
{
	/// <summary>
	/// E2E only: lets specs make a data type save fail inside a conversion. Deletes a data type
	/// whose name contains "E2E Vanish" right after it is saved, so a later step that looks it up throws. Throws for a data type whose
	/// name contains "E2E Throw", and cancels the save for one containing "E2E Cancel". Only during a request to an AutoBlockListApi Convert route.
	/// </summary>
	internal class E2EDataTypeSavingHandler : INotificationHandler<DataTypeSavingNotification>, INotificationHandler<DataTypeSavedNotification>
	{
		private const string ThrowMarker = "E2E Throw";
		private const string CancelMarker = "E2E Cancel";
		private const string ConvertRoute = "/AutoBlockListApi/Convert";

		private const string VanishMarker = "E2E Vanish";

		private readonly IHttpContextAccessor _httpContextAccessor;
		private readonly IDataTypeService _dataTypeService;

		public E2EDataTypeSavingHandler(IHttpContextAccessor httpContextAccessor, IDataTypeService dataTypeService)
		{
			_httpContextAccessor = httpContextAccessor;
			_dataTypeService = dataTypeService;
		}

		public void Handle(DataTypeSavedNotification notification)
		{
			var path = _httpContextAccessor.HttpContext?.Request.Path.Value;
			if (path is null || !path.Contains(ConvertRoute, StringComparison.OrdinalIgnoreCase))
				return;

			foreach (var dataType in notification.SavedEntities.Where(x => (x.Name ?? string.Empty).Contains(VanishMarker, StringComparison.Ordinal)).ToList())
				_dataTypeService.Delete(dataType);
		}

		public void Handle(DataTypeSavingNotification notification)
		{
			var path = _httpContextAccessor.HttpContext?.Request.Path.Value;
			if (path is null || !path.Contains(ConvertRoute, StringComparison.OrdinalIgnoreCase))
				return;

			if (notification.SavedEntities.Any(x => (x.Name ?? string.Empty).Contains(ThrowMarker, StringComparison.Ordinal)))
				throw new InvalidOperationException("Data type save failed on purpose by the E2E handler");

			if (notification.SavedEntities.Any(x => (x.Name ?? string.Empty).Contains(CancelMarker, StringComparison.Ordinal)))
				notification.CancelOperation(new EventMessage("E2E", "Data type save cancelled on purpose by the E2E handler", EventMessageType.Error));
		}
	}
}
