using AutoBlockList.Dtos;
using AutoBlockList.Hubs;
using Umbraco.Extensions;
using AutoBlockList.Constants;
using Umbraco.Cms.Core.Models;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Umbraco.Cms.Core.Services;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.DependencyInjection;
using AutoBlockList.Helpers;
using AutoBlockList.Services;
using AutoBlockList.Services.interfaces;
using Umbraco.Cms.Web.Common.Attributes;
using static Umbraco.Cms.Core.Constants;
using Microsoft.AspNetCore.Authorization;
using Umbraco.Cms.Web.Common.Controllers;
using Umbraco.Cms.Web.Common.Authorization;

namespace AutoBlockList.Controllers
{
	[IsBackOffice]
	[Authorize(Policy = AuthorizationPolicies.SectionAccessSettings)]
	public class AutoBlockListApiController : UmbracoApiController
	{
		private readonly IMacroService _macroService;
		private readonly IContentService _contentService;
		private readonly IDataTypeService _dataTypeService;
		private readonly ILogger<AutoBlockListApiController> _logger;
		private readonly IContentTypeService _contentTypeService;
		private readonly IAutoBlockListService _autoBlockListService;
		private readonly IAutoBlockListMacroService _autoBlockListMacroService;
		private readonly IAutoBlockListContext _autoBlockListContext;
		private readonly IAutoBlockListHubClientFactory _autoBlockListHubClientFactory;
		private List<Guid>? _macroContentTypeKeys;

		public AutoBlockListApiController(IMacroService macroService,
			IContentService contentService,
			IDataTypeService dataTypeService,
			ILogger<AutoBlockListApiController> logger,
			IContentTypeService contentTypeService,
			IAutoBlockListService autoBlockListService,
			IAutoBlockListMacroService autoBlockListMacroService,
			IAutoBlockListContext autoBlockListContext,
			IAutoBlockListHubClientFactory autoBlockListHubClientFactory)
		{
			_macroService = macroService;
			_logger = logger;
			_contentService = contentService;
			_dataTypeService = dataTypeService;
			_contentTypeService = contentTypeService;
			_autoBlockListService = autoBlockListService;
			_autoBlockListMacroService = autoBlockListMacroService;
			_autoBlockListContext = autoBlockListContext;
			_autoBlockListHubClientFactory = autoBlockListHubClientFactory;
		}

		#region Macros
		[HttpGet]
		public PagedResult<DisplayAutoBlockListContent> GetAllContentWithTinyMce(int page)
			=> ToDisplayPage(PageStatusService.GetMacroPage(page));

		[HttpGet]
		public ConvertCounts GetMacroCounts()
			=> PageStatusService.GetMacroCounts();

		// Every type that can hold a macro in a block, own properties or composed. Read once per run: the controller lives for one request.
		private List<Guid> GetMacroContentTypeKeys() => _macroContentTypeKeys ??= _contentTypeService.GetAll()
			.Where(x => x.CompositionPropertyTypes.Any(p => AutoBlockListConstants.RichTextEditor_Block_Alias.Contains(p.PropertyEditorAlias)))
			.Select(x => x.Key)
			.ToList();

		[HttpPost]
		public IActionResult ConvertMacro(ConvertDto dto)
			=> RunConvert(dto.ConnectionId, () => dto.Contents, (page, contentTypeKey, _) => ConvertMacroPage(page, contentTypeKey));

		[HttpPost]
		public IActionResult ConvertAllMacro(ConvertAllDto dto)
			=> RunConvert(dto.ConnectionId, () => ToContents(PageStatusService.ReadMacroStatusFresh()), (page, contentTypeKey, _) => ConvertMacroPage(page, contentTypeKey));

		// Converts the macros on one page and returns its page line. A page with nothing changed, or with a macro that failed, isn't saved.
		// An exception is turned into the failed line by the runner.
		private ConvertReport ConvertMacroPage(ConvertPage page, Guid contentTypeKey)
		{
			var client = _autoBlockListContext.Client;
			var pageLine = new ConvertReport { Status = AutoBlockListConstants.Status.Failed };

			var content = _contentService.GetById(page.Id);
			if (content == null)
			{
				pageLine.ErrorMessage = $"Failed to find node with id {page.Id}";
				return pageLine;
			}

			var hasUnpublishedChanges = _contentService.HasUnpublishedChanges(content);
			var fullContentType = _contentTypeService.Get(contentTypeKey)
				?? throw new InvalidOperationException($"Document type {contentTypeKey} not found");

			client?.CurrentTask($"Converting macros on page: '{content.Name}'");

			bool shouldSave = false;
			bool failed = false;

			var tinyMcePropertyTypes = fullContentType.CompositionPropertyTypes.Where(x => x.PropertyEditorAlias == PropertyEditors.Aliases.TinyMce).ToList();

			foreach (var tinyMceDataType in tinyMcePropertyTypes)
			{
				client?.CurrentTask($"Checking for macros in rich text editor with name: '{tinyMceDataType.Name}'");

				if (tinyMceDataType.VariesByCulture())
				{
					foreach (var culture in content.AvailableCultures)
					{
						shouldSave |= _autoBlockListMacroService.ProcessContentForMacroConversion(content, tinyMceDataType, culture, out var macroFailed);
						failed |= macroFailed;
					}
				}
				else
				{
					shouldSave |= _autoBlockListMacroService.ProcessContentForMacroConversion(content, tinyMceDataType, null, out var macroFailed);
					failed |= macroFailed;
				}
			}

			var blockPropertyTypes = fullContentType.CompositionPropertyTypes.Where(x => x.PropertyEditorAlias == PropertyEditors.Aliases.BlockList || x.PropertyEditorAlias == PropertyEditors.Aliases.BlockGrid).ToList();

			if (blockPropertyTypes.Any())
			{
				var contentTypeKeys = GetMacroContentTypeKeys();

				foreach (var blockPropertyType in blockPropertyTypes)
				{
					client?.CurrentTask($"Checking for macros in {blockPropertyType.PropertyEditorAlias} with name: '{blockPropertyType.Name}'");

					if (blockPropertyType.VariesByCulture())
					{
						foreach (var culture in content.AvailableCultures)
						{
							var stringValue = content.GetValue<string>(blockPropertyType.Alias, culture);

							if (string.IsNullOrWhiteSpace(stringValue))
								continue;

							var processedBlockValue = _autoBlockListMacroService.ProcessBlockValues(stringValue, contentTypeKeys, culture, out var macroFailed);
							failed |= macroFailed;

							if (!string.IsNullOrEmpty(processedBlockValue) && processedBlockValue != stringValue)
							{
								shouldSave = true;
								content.SetValue(blockPropertyType.Alias, processedBlockValue, culture);
							}
						}
					}
					else
					{
						var stringValue = content.GetValue<string>(blockPropertyType.Alias);

						if (string.IsNullOrWhiteSpace(stringValue))
							continue;

						var processedBlockValue = _autoBlockListMacroService.ProcessBlockValues(stringValue, contentTypeKeys, null, out var macroFailed);
						failed |= macroFailed;

						if (!string.IsNullOrEmpty(processedBlockValue) && processedBlockValue != stringValue)
						{
							shouldSave = true;
							content.SetValue(blockPropertyType.Alias, processedBlockValue);
						}
					}
				}
			}

			if (failed)
			{
				pageLine.ErrorMessage = "A macro wasn't converted. See its line in the report.";
				return pageLine;
			}

			// Such a page stays on the list, so it failed: "skipped" or "converted" would end the run with the success message.
			if (HasMacroLeft(content))
			{
				pageLine.ErrorMessage = "The page still has a macro in a place the conversion can't reach. Open the page, replace the macro if you see it, and save the page.";
				return pageLine;
			}

			if (!shouldSave)
			{
				pageLine.Status = AutoBlockListConstants.Status.Skipped;
				pageLine.ErrorMessage = "No macros to convert";
				return pageLine;
			}

			client?.CurrentTask("Saving node: " + content.Name);
			// From the request, not the public constructor, which would change for this one call.
			var localizationService = HttpContext.RequestServices.GetRequiredService<ILocalizationService>();
			var save = _contentService.SaveConverted(localizationService, content, _autoBlockListService.GetSaveAndPublishSetting(), hasUnpublishedChanges);
			pageLine.ErrorMessage = PageSaveHelper.SaveMessage(save);
			if (!save.Saved)
				return pageLine;

			// Saved but not published still counts as converted: the dashboard reads the saved draft.
			pageLine.Status = AutoBlockListConstants.Status.Success;
			return pageLine;
		}

		// The same values the dashboard checks: the ones each property uses now, not those left from when it varied by culture.
		private bool HasMacroLeft(IContent content)
			=> content.Properties
				.Where(x => AutoBlockListConstants.RichTextEditor_Block_Alias.Contains(x.PropertyType.PropertyEditorAlias))
				.Any(x => x.Values.Any(v => x.PropertyType.SupportsVariation(v.Culture, v.Segment) && _autoBlockListMacroService.HasMacro(v.EditedValue as string ?? string.Empty)));

		[HttpPost]
		public IActionResult RemoveAllMacro(ConvertDto dto)
		{
			var client = _autoBlockListHubClientFactory.CreateClient(dto.ConnectionId);
			_autoBlockListContext.SetClient(client);

			try
			{
				var macros = _macroService.GetAll();
				if (macros != null && macros.Any())
				{
					foreach (var macro in macros)
					{
						var report = new ConvertReport()
						{
							Task = $"Removing macro: '{macro.Name}'",
							Status = AutoBlockListConstants.Status.Failed
						};

						client.UpdateItem(macro.Name);
						client.CurrentTask(report.Task);

						try
						{
							_macroService.Delete(macro);
						}
						catch (Exception ex)
						{
							_logger.LogError(ex, "Failed to remove macro {Name}", macro.Name);
							report.ErrorMessage = AutoBlockListConstants.CheckLogs;
							client.AddReport(report);
							return Problem(ex.Message, statusCode: StatusCodes.Status500InternalServerError);
						}

						report.Status = AutoBlockListConstants.Status.Success;
						client.AddReport(report);
					}
				}
				else
				{
					client.AddReport(new ConvertReport()
					{
						Task = $"Removing macros",
						Status = AutoBlockListConstants.Status.Skipped,
						ErrorMessage = "No macros found to remove"
					});
				}
			}
			catch (Exception ex)
			{
				_logger.LogError(ex, "Failed to remove macros");
				client.AddReport(new ConvertReport()
				{
					Task = "Removing macros",
					Status = AutoBlockListConstants.Status.Failed,
					ErrorMessage = AutoBlockListConstants.CheckLogs
				});
				return Problem(ex.Message, statusCode: StatusCodes.Status500InternalServerError);
			}
			finally
			{
				_autoBlockListContext.Client?.Done();
				_autoBlockListContext.ClearClient();
			}

			return Ok();
		}

		#endregion

		#region NestedContent
		[HttpGet]
		public PagedResult<DisplayAutoBlockListContent> GetAllContentWithNC(int page)
			=> ToDisplayPage(PageStatusService.GetNestedContentPage(page));

		[HttpGet]
		public ConvertCounts GetNCCounts()
			=> PageStatusService.GetNestedContentCounts();

		// Internal services come from the request, not the public constructor.
		private PageStatusService PageStatusService => HttpContext.RequestServices.GetRequiredService<PageStatusService>();

		private PagedResult<DisplayAutoBlockListContent> ToDisplayPage(PagedResult<PageStatus> statuses)
		{
			var contentTypes = _contentTypeService.GetAll().ToDictionary(x => x.Key);

			return new PagedResult<DisplayAutoBlockListContent>(statuses.TotalItems, statuses.PageNumber, statuses.PageSize)
			{
				Items = statuses.Items?.Select(x => new DisplayAutoBlockListContent
				{
					Id = x.Id,
					Name = x.Name,
					Published = x.Published,
					ContentTypeKey = x.ContentTypeKey,
					ContentType = contentTypes.TryGetValue(x.ContentTypeKey, out var contentType) ? new SimpleContentType(contentType) : null,
					HasBLAssociated = x.Converted
				}).ToList()
			};
		}


		[HttpPost]
		public IActionResult ConvertNC(ConvertDto dto)
			=> RunConvert(dto.ConnectionId, () => dto.Contents, ConvertNestedContentPage);

		[HttpPost]
		public IActionResult ConvertAllNC(ConvertAllDto dto)
			=> RunConvert(dto.ConnectionId, () => ToContents(PageStatusService.ReadNestedContentStatusFresh()), ConvertNestedContentPage);

		// Convert all takes every page that isn't converted, as the list stands now.
		private static IEnumerable<AutoBlockListContent> ToContents(IEnumerable<PageStatus> statuses)
			=> statuses.Where(x => !x.Converted).Select(x => new AutoBlockListContent { Id = x.Id, Name = x.Name, ContentTypeKey = x.ContentTypeKey });

		// The one run behind every convert route: answers 200 once the run is done, even when pages failed,
		// and 500 only when something outside a page broke. The pages are picked inside the try so a failed read is a 500 too.
		// Only Done ends the run in the overlay, since a host can cut off a long request, so a 500 sends a failed line and Done first.
		private IActionResult RunConvert(string? connectionId,
			Func<IEnumerable<AutoBlockListContent>?> getContents,
			Func<ConvertPage, Guid, ConvertRunContext, ConvertReport> convertPage)
		{
			IAutoBlockListHubClient? client = null;
			try
			{
				client = _autoBlockListHubClientFactory.CreateClient(connectionId);
				_autoBlockListContext.SetClient(client);

				var distinctContents = (getContents() ?? Enumerable.Empty<AutoBlockListContent>()).GroupBy(x => x.Id).Select(x => x.First()).ToList();
				var pages = distinctContents.Select(x => new ConvertPage(x.Id, x.Name ?? string.Empty));
				var contentTypeKeys = distinctContents.ToDictionary(x => x.Id, x => x.ContentTypeKey);

				HttpContext.RequestServices.GetRequiredService<ConvertRunner>()
					.Run(client, pages, (page, context) => convertPage(page, contentTypeKeys[page.Id], context));
			}
			catch (Exception ex)
			{
				_logger.LogError(ex, "Failed to convert");

				try
				{
					client?.AddReport(new ConvertReport
					{
						Task = "The conversion stopped before it finished",
						Status = AutoBlockListConstants.Status.Failed,
						ErrorMessage = $"Pages not listed here weren't converted. {AutoBlockListConstants.CheckLogs}"
					});
					client?.Done();
				}
				catch (Exception sendEx)
				{
					_logger.LogError(sendEx, "Failed to send the stopped line and Done to the client");
				}

				return Problem(ex.Message, statusCode: StatusCodes.Status500InternalServerError);
			}
			finally
			{
				_autoBlockListContext.ClearClient();
			}

			return Ok();
		}

		// Converts the page's data types and document type once per run, then the page. A failed type returns
		// before the page, so the page isn't saved onto a document type without a Block List property.
		private ConvertReport ConvertNestedContentPage(ConvertPage page, Guid contentTypeKey, ConvertRunContext context)
		{
			_autoBlockListContext.Client?.UpdateStep("dataTypes");

			var fullContentType = _contentTypeService.Get(contentTypeKey)
				?? throw new InvalidOperationException($"Document type {contentTypeKey} not found");
			var ncDataTypes = _autoBlockListService.GetDataTypesInContentType(fullContentType).ToArray();

			foreach (var dataType in ncDataTypes)
			{
				if (!context.ConvertOnce(dataType.Key, fullContentType.Name ?? string.Empty, () => _autoBlockListService.ConvertNCDataType(dataType.Id)))
					return StoppedPageLine();
			}

			_autoBlockListContext.Client?.UpdateStep("contentTypes");

			var typeName = fullContentType.Name ?? string.Empty;
			var onPage = ncDataTypes.Where(x => IsOnPage(fullContentType, x)).ToArray();

			// The page's own Block List properties belong to this document type; an element type's belong to the
			// data type, however many page types use it, so each is added once per run.
			if (!context.ConvertOnce(fullContentType.Key, typeName, () => AddDataTypesToContentType(onPage.Select(x => (x, (IEnumerable<IContentType>)new[] { fullContentType })))))
				return StoppedPageLine();

			foreach (var dataType in ncDataTypes.Except(onPage))
			{
				if (!context.ConvertOnce($"element-types:{dataType.Key}", typeName, () => AddDataTypesToContentType(new[] { (dataType, _autoBlockListService.GetElementContentTypesFromDataType(dataType)) })))
					return StoppedPageLine();
			}

			_autoBlockListContext.Client?.UpdateStep("content");
			return _autoBlockListService.ConvertContent(page.Id);
		}

		// The runner fills in the status and the message once a type failed.
		private static ConvertReport StoppedPageLine()
			=> new() { Status = AutoBlockListConstants.Status.Failed };

		private static bool IsOnPage(IContentType contentType, IDataType dataType)
			=> contentType.PropertyTypes.Any(x => x.DataTypeId == dataType.Id)
				|| contentType.CompositionPropertyTypes.Any(x => x.DataTypeId == dataType.Id);

		private ConvertReport AddDataTypesToContentType(IEnumerable<(IDataType DataType, IEnumerable<IContentType> Targets)> steps)
		{
			foreach (var (dataType, targets) in steps)
			{
				foreach (var target in targets)
				{
					var report = _autoBlockListService.AddDataTypeToContentType(target, dataType);
					if (report.Status == AutoBlockListConstants.Status.Failed)
						return report;
				}
			}

			return new ConvertReport { Status = AutoBlockListConstants.Status.Success };
		}

		[HttpPost]
		public IActionResult RemoveAllNC(ConvertDto dto)
		{
			var client = _autoBlockListHubClientFactory.CreateClient(dto.ConnectionId);
			_autoBlockListContext.SetClient(client);

			try
			{
				var dataTypes = _dataTypeService.GetByEditorAlias(PropertyEditors.Aliases.NestedContent);
				if (dataTypes != null && dataTypes.Any())
				{
					foreach (var dataType in dataTypes)
					{
						var report = new ConvertReport()
						{
							Task = $"Removing nested content data type: '{dataType.Name}'",
							Status = AutoBlockListConstants.Status.Failed
						};

						client.UpdateItem(dataType.Name);
						client.CurrentTask(report.Task);

						try
						{
							_dataTypeService.Delete(dataType);
						}
						catch (Exception ex)
						{
							_logger.LogError(ex, "Failed to remove nested content data type {Name}", dataType.Name);
							report.ErrorMessage = AutoBlockListConstants.CheckLogs;
							client.AddReport(report);
							return Problem(ex.Message, statusCode: StatusCodes.Status500InternalServerError);
						}

						report.Status = AutoBlockListConstants.Status.Success;
						client.AddReport(report);
					}
				}
				else
				{
					client.AddReport(new ConvertReport()
					{
						Task = $"Removing nested content data types",
						Status = AutoBlockListConstants.Status.Skipped,
						ErrorMessage = "No nested content data types found to remove"
					});
				}
			}
			catch (Exception ex)
			{
				_logger.LogError(ex, "Failed to remove nested content data types");
				client.AddReport(new ConvertReport()
				{
					Task = "Removing nested content data types",
					Status = AutoBlockListConstants.Status.Failed,
					ErrorMessage = AutoBlockListConstants.CheckLogs
				});
				return Problem(ex.Message, statusCode: StatusCodes.Status500InternalServerError);
			}
			finally
			{
				_autoBlockListContext.Client?.Done();
				_autoBlockListContext.ClearClient();
			}

			return Ok();
		}
		#endregion
	}
}