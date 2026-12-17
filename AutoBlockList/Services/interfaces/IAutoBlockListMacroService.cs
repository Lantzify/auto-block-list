using Umbraco.Cms.Core;
using AutoBlockList.Dtos;
using Umbraco.Cms.Core.Models;
using Umbraco.Cms.Core.PropertyEditors;

namespace AutoBlockList.Services.interfaces
{
    public interface IAutoBlockListMacroService
	{
		string GetFolderNameForContentTypes();
		string[] GetMacroStrings(string content);
		Dictionary<string, object> GetParametersFromMacro(string macroString);
		bool HasMacro(string content);
		string ProcessBlockValues(string stringValue, IEnumerable<Guid> contentTypeKeys, string? culture = null);
		/// <summary>Also says whether a macro failed to convert. The default can't know, so it says none did.</summary>
		string ProcessBlockValues(string stringValue, IEnumerable<Guid> contentTypeKeys, string? culture, out bool failed)
		{
			failed = false;
			return ProcessBlockValues(stringValue, contentTypeKeys, culture);
		}
		string ProcessTinyMceContentForMacroConversion(string tinyMceContent, IPropertyType tinyMceDataType, string? culture = null);
		/// <summary>Also says whether a macro failed to convert. The default can't know, so it says none did.</summary>
		string ProcessTinyMceContentForMacroConversion(string tinyMceContent, IPropertyType tinyMceDataType, string? culture, out bool failed)
		{
			failed = false;
			return ProcessTinyMceContentForMacroConversion(tinyMceContent, tinyMceDataType, culture);
		}
		bool ProcessContentForMacroConversion(IContent content, IPropertyType tinyMceDataType, string? culture = null);
		/// <summary>Also says whether a macro failed to convert. The default can't know, so it says none did.</summary>
		bool ProcessContentForMacroConversion(IContent content, IPropertyType tinyMceDataType, string? culture, out bool failed)
		{
			failed = false;
			return ProcessContentForMacroConversion(content, tinyMceDataType, culture);
		}
		ContentType ConvertMacroToContentType(IMacro macro);
		ConvertReport CreatePartialView(IMacro macro, string contentTypeAlias);
		Dictionary<string, object> ConvertMacroParameterValues(Dictionary<string, object> parameters, IContentTypeComposition contentType);
		string ConvertIdsToUdis(string value, string parameterAlias, string macroAlias);
		RichTextEditorValue ReplaceMacroWithBlockList(string macroString, Dictionary<string, object> parameters, RichTextConfigurationEditor configEditor, IDataType dataType, ContentType contentType, RichTextEditorValue richTextEditorValue);
	}
}